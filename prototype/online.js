// 房间连接与延迟测量。离开后忽略旧连接上迟到的消息。
window.createLobby = function createLobby(onState, onMenu) {
  'use strict';
  const PUBLIC_SERVER = 'ws://47.100.30.243:8080';
  const SERVER_KEY = 'bomb-defuse-server-url';
  const byId = id => document.getElementById(id);
  const lobby = byId('lobby');
  const form = byId('room-form');
  const status = byId('room-status');
  const address = byId('server-url');
  const code = byId('room-code');
  const network = byId('network');
  let socket, timer, label, lastResponse, attemptedUrl = '', manualAddress = false;

  // 从 http(s) 页面打开时默认连当前页面同源服务器（本地页面即本机），
  // 本地文件 / 桌面版打开时默认连公网服务器。
  function defaultServerUrl() {
    const { protocol, host } = location;
    if ((protocol === 'http:' || protocol === 'https:') && host) {
      return (protocol === 'https:' ? 'wss://' : 'ws://') + host;
    }
    return PUBLIC_SERVER;
  }

  function savedServerUrl() {
    try { return localStorage.getItem(SERVER_KEY) || ''; } catch { return ''; }
  }

  function rememberServerUrl(url) {
    try { localStorage.setItem(SERVER_KEY, url); } catch {}
  }

  function fillServerUrl() {
    if (manualAddress && address.value.trim()) return;
    address.value = savedServerUrl() || defaultServerUrl();
  }

  fillServerUrl();
  address.addEventListener('input', () => { manualAddress = true; });

  function send(message) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  function disconnect() {
    clearInterval(timer);
    const old = socket;
    socket = null;
    old?.close();
    network.hidden = true;
    document.body.classList.remove('online');
    lobby.hidden = true;
    onMenu();
  }

  function open(message = '') {
    disconnect();
    fillServerUrl();
    byId('menu').hidden = true;
    lobby.hidden = false;
    form.hidden = false;
    status.textContent = message;
  }

  function connect(type) {
    if (type === 'join' && !/^\d{4}$/.test(code.value)) {
      status.textContent = '请输入 4 位数字房间码';
      return;
    }
    const urlText = address.value.trim();
    let ws;
    try {
      const url = new URL(urlText);
      if (!['ws:', 'wss:'].includes(url.protocol)) throw new Error();
      ws = socket = new WebSocket(url);
    } catch {
      status.textContent = '请检查 ws:// 或 wss:// 服务器地址：' + (urlText || '（空）');
      return;
    }
    attemptedUrl = urlText;
    form.hidden = true;
    status.textContent = '正在连接…';
    lastResponse = performance.now();
    timer = setInterval(() => {
      if (performance.now() - lastResponse > 10000) return open('连接超时：' + attemptedUrl + ' 请检查服务器地址或网络');
      send({ type: 'ping', time: performance.now() });
    }, 2000);
    ws.onopen = () => {
      if (socket === ws) send({ type, code: code.value });
    };
    ws.onclose = e => {
      if (socket === ws) open(e.reason ? e.reason + '（' + attemptedUrl + '）' : '连接已断开：' + attemptedUrl + ' 请检查服务器地址或网络');
    };
    ws.onmessage = e => {
      if (socket !== ws) return;
      lastResponse = performance.now();
      const msg = JSON.parse(e.data);
      if (msg.type === 'joined') {
        rememberServerUrl(attemptedUrl);
        label = '房间 ' + msg.code + ' · ' + (msg.index ? '玩家 B（你） vs 玩家 A' : '玩家 A（你） vs 玩家 B');
        status.textContent = '房间码 ' + msg.code + '\n已连接 · 等待对手加入…';
        network.textContent = label + ' · 已连接';
        send({ type: 'ping', time: performance.now() });
      } else if (msg.type === 'pong') {
        network.textContent = label + ' · 在线 ' + Math.round(performance.now() - msg.time) + ' ms';
      } else if (msg.type === 'state') {
        lobby.hidden = true;
        network.hidden = false;
        document.body.classList.add('online');
        document.body.classList.remove('menu-open');
        onState(msg.state, msg.now);
      } else if (msg.type === 'waiting') {
        byId('restart-btn').disabled = true;
        byId('restart-btn').textContent = '等待对方确认…';
      }
    };
  }

  byId('online').addEventListener('click', e => {
    e.stopPropagation();
    open();
  });
  byId('back').addEventListener('click', disconnect);
  byId('return-menu').addEventListener('click', disconnect);
  byId('create').addEventListener('click', () => connect('create'));
  byId('join').addEventListener('click', () => connect('join'));
  return { send, disconnect, get visible() { return !lobby.hidden; } };
};
