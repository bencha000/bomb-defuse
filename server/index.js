'use strict';

const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { randomInt } = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');
const { createGame } = require('../prototype/core');
const { netcode } = require('../prototype/config');

const hz = netcode.serverTickHz;
const rooms = new Map();
const maxRooms = 16;
const files = new Map(['index.html', 'audio.js', 'config.js', 'core.js', 'game.js', 'online.js']
  .map(name => ['/' + name, fs.readFileSync(path.join(__dirname, '../prototype', name))]));

const server = http.createServer((req, res) => {
  const pathname = req.url.split('?')[0];
  const file = pathname === '/' ? '/index.html' : pathname;
  if (req.method !== 'GET' || !files.has(file)) return res.writeHead(404).end();
  res.writeHead(200, {
    'Content-Type': (file.endsWith('.html') ? 'text/html' : 'text/javascript') + '; charset=utf-8',
    'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff'
  });
  res.end(files.get(file));
});
server.maxConnections = 64;
const wss = new WebSocketServer({ server, maxPayload: 1024, perMessageDeflate: false });

function send(ws, data) {
  if (ws.readyState !== WebSocket.OPEN) return;
  if (ws.bufferedAmount > 65536) return ws.terminate();
  ws.send(typeof data === 'string' ? data : JSON.stringify(data));
}

function start(room) {
  room.game = createGame({ pvp: true, now: performance.now() });
  room.rematch = new Set();
  for (const ws of room.clients) ws.lastState = null;
}

function enter(ws, msg) {
  let room;
  if (msg.type === 'create') {
    if (rooms.size >= maxRooms) return ws.close(4001, '服务器房间已满');
    let code;
    do code = String(randomInt(1000, 10000)); while (rooms.has(code));
    room = { code, clients: [], game: null };
    rooms.set(code, room);
  } else if (msg.type === 'join') {
    room = rooms.get(msg.code);
    if (!room) return ws.close(4001, '房间不存在，请检查房间码');
    if (room.clients.length >= 2) return ws.close(4001, '房间已满');
  } else return ws.close(4001, '请先创建或加入房间');
  ws.room = room;
  ws.index = room.clients.push(ws) - 1;
  send(ws, { type: 'joined', code: room.code, index: ws.index });
  if (room.clients.length === 2) start(room);
}

wss.on('connection', ws => {
  ws.on('error', () => ws.terminate());
  ws.on('close', () => {
    const room = ws.room;
    if (!room || rooms.get(room.code) !== room) return;
    rooms.delete(room.code);
    for (const client of room.clients) {
      if (client !== ws) client.close(4002, '对手已离开，房间已关闭');
    }
  });
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.created = ws.windowStart = performance.now();
  ws.count = 0;
  ws.on('message', (data, binary) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    if (now - ws.windowStart >= 1000) {
      ws.windowStart = now;
      ws.count = 0;
    }
    if (binary || ++ws.count > netcode.clientInputHz * 2) return ws.close(4003, '输入无效或过于频繁');
    let msg;
    try { msg = JSON.parse(data); } catch { return ws.close(4003, '无效消息'); }
    if (!msg || typeof msg.type !== 'string') return;
    const room = ws.room;
    if (!room) return enter(ws, msg);
    if (msg.type === 'ping' && Number.isFinite(msg.time)) return send(ws, { type: 'pong', time: msg.time });
    if (!room.game) return;
    if (room.game.round.phase === 'finished') {
      if (msg.type === 'rematch') {
        room.rematch.add(ws);
        if (room.rematch.size === 2) start(room);
        else send(ws, { type: 'waiting' });
      }
      return;
    }
    if (msg.type === 'input') ws.lastInput = now;
    room.game.command(ws.index, msg, now);
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    const age = performance.now() - ws.created;
    if (!ws.alive || (!ws.room && age > 10000)) ws.terminate();
    else if (ws.room && !ws.room.game && age > 600000) ws.close(4002, '等待超时，请重新建房');
    else {
      ws.alive = false;
      ws.ping();
    }
  }
}, 10000);

// 所有房间共享时钟。模拟步长固定，休眠后不追赶长时间积压的 tick。
let next = performance.now();
function tick() {
  // 使用预定 tick 时刻避免定时器几毫秒的抖动拖慢自动武器。
  const now = next;
  for (const room of rooms.values()) {
    const game = room.game;
    if (!game || game.round.phase === 'finished') continue;
    for (const ws of room.clients) {
      if (now - ws.lastInput > 500) game.command(ws.index, { type: 'input', keys: [], aim: game.players[ws.index].aim }, now);
    }
    game.step(now, 1 / hz);
    for (const ws of room.clients) {
      const state = game.view(ws.index);
      // 静止时每秒校时一次，事件始终发送。
      const json = JSON.stringify(state);
      if (json === ws.lastState && !state.events.length && now - ws.lastSend < 1000) continue;
      ws.lastState = json;
      ws.lastSend = now;
      send(ws, `{"type":"state","now":${now},"state":${json}}`);
    }
  }
  next = Math.max(next + 1000 / hz, performance.now());
  setTimeout(tick, Math.max(0, next - performance.now()));
}

const host = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT || 8080);
server.listen(port, host, () => {
  console.log(`Bomb Defuse http://${host}:${server.address().port} · ${hz} Hz`);
  tick();
});
