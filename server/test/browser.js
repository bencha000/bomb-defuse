// 先在 127.0.0.1:8080 启动服务器。测试只观察 WebSocket 回包，用键鼠操作游戏。
'use strict';
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const file = pathToFileURL(path.resolve(__dirname, '../../prototype/index.html')).href;
const errors = [];
const wait = async (check, description, timeout = 9000) => {
  const end = Date.now() + timeout;
  while (!check()) {
    if (errors.length) throw errors[0];
    if (Date.now() > end) throw new Error('Timeout: ' + description);
    await delay(15);
  }
};

async function open(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(8000);
  page.on('pageerror', err => { console.error(err); errors.push(err); });
  page.on('websocket', ws => {
    assert.equal(ws.url(), 'ws://127.0.0.1:8080/');
    ws.on('framereceived', ({ payload }) => {
      const msg = JSON.parse(payload);
      if (msg.type === 'state') page.state = msg.state;
    });
  });
  await page.goto(url);
  return page;
}

async function move(page, key, axis, target) {
  const sign = ['w', 'a'].includes(key) ? -1 : 1;
  await page.keyboard.down(key);
  await wait(() => (target - page.state.player[axis]) * sign <= 0.3, key + ' to ' + target);
  await page.keyboard.up(key);
  await wait(() => !page.state.player.speed, 'stop');
}

async function buy(page, digit) {
  await page.keyboard.press('b');
  await page.waitForSelector('#shop');
  if (digit) await page.keyboard.press(digit);
  await page.keyboard.press('b');
}

async function pvp(browser) {
  const a = await open(browser, file);
  const b = await open(browser, 'http://127.0.0.1:8080/');
  const both = [a, b];
  for (const p of both) await p.click('#online');
  assert.equal(await a.inputValue('#server-url'), 'ws://47.100.30.243:8080');
  assert.equal(await b.inputValue('#server-url'), 'ws://127.0.0.1:8080');
  // 本地文件 / 桌面版默认公网服务器，本机测试时手动填回本机地址
  await a.fill('#server-url', 'ws://127.0.0.1:8080');
  await a.click('#create');
  await a.getByText(/房间码 \d{4}/).waitFor();
  const code = (await a.textContent('#room-status')).match(/\d{4}/)[0];
  await b.fill('#room-code', code);
  await b.click('#join');
  await wait(() => both.every(p => p.state?.round.phase === 'buy'), 'join');
  console.log('joined', await a.textContent('#network'), await b.textContent('#network'));
  const third = await open(browser, file);
  await third.click('#online');
  await third.fill('#server-url', 'ws://127.0.0.1:8080');
  await third.fill('#room-code', code);
  await third.click('#join');
  await third.getByText('房间已满').waitFor();
  await third.close();

  for (let i = 1; i <= 5; i++) {
    await wait(() => both.every(p => p.state.round.phase === 'buy' && p.state.round.number === i), 'buy ' + i);
    await buy(a, i === 1 ? '6' : null);
    await buy(b, i === 1 ? '6' : i === 2 ? '2' : null);
    await wait(() => both.every(p => p.state.round.phase === 'combat'), 'ready');
    if (i === 1) {
      assert.equal(a.state.match.money, 150);
      assert.equal(b.state.player.armorLeft, 50);
      await move(a, 'w', 'y', 11);
      await move(a, 'd', 'x', 16);
      await a.keyboard.down('e');
      await wait(() => b.state.round.bomb, 'plant');
      await a.keyboard.up('e');
      assert.equal(a.state.round.bomb.site.name, 'A');
      assert.equal(a.state.match.money, 450);
      await move(b, 's', 'y', a.state.player.y);
    } else {
      assert.equal(b.state.player.weaponIndex, 1);
      await move(a, 'w', 'y', 4.5);
    }
    const me = b.state.player;
    const point = a.state.player;
    const x = 640 + (point.x - Math.max(16, me.x)) * 40;
    const y = 400 + (point.y - Math.max(10, me.y)) * 40;
    for (let j = 0; j < 10 && !a.state.player.dead; j++) {
      await b.mouse.click(x, y);
      await delay(300);
    }
    assert.equal(a.state.player.dead, true);
    if (i === 1) {
      assert.equal(b.state.round.phase, 'combat');
      await move(b, 'a', 'x', point.x + 0.6);
      await b.keyboard.down('e');
      await wait(() => b.state.round.phase === 'result', 'defuse');
      await b.keyboard.up('e');
    }
    await wait(() => both.every(p => p.state.match.defense === i), 'score');
    assert.equal(b.state.round.resultInfo.reason, i === 1 ? 'defuse' : 'elimination');
    console.log(i, await b.textContent('#banner-reason'), b.state.match);
  }
  for (const p of both) await p.waitForSelector('#result-screen');
  assert.equal(await b.textContent('#rs-kills'), '5');
  assert.equal(await b.textContent('#rs-title'), '胜利');
  assert.equal(await a.textContent('#rs-title'), '失败');
  await a.click('#restart-btn');
  await a.getByText('等待对方确认…').waitFor();
  await b.click('#restart-btn');
  await wait(() => both.every(p => p.state.round.phase === 'buy' && p.state.match.defense === 0), 'rematch');
  await b.keyboard.press('Escape');
  await a.getByText(/对手已离开/).waitFor();
  await a.click('#back');
  for (const p of both) {
    await p.waitForSelector('#menu');
    await p.close();
  }
  console.log('PvP, rematch, disconnect OK');
}

async function solo(browser) {
  const page = await open(browser, file);
  await page.keyboard.press('f');
  await page.keyboard.press('g');
  await page.click('#solo');
  await buy(page, '6');
  await page.getByText('防守方 · 困难', { exact: true }).waitFor();
  await page.keyboard.down('s');
  await delay(1150);
  await page.keyboard.up('s');
  await page.waitForSelector('#banner', { timeout: 65000 });
  console.log('solo', await page.textContent('#banner-reason'), await page.textContent('#defense'));
  await page.getByText(/第 2 回合 · 购买/).waitFor();
  await page.close();
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    await Promise.all([pvp(browser), solo(browser)]);
    assert.deepEqual(errors, []);
    console.log('No page errors');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
