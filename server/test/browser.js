// 先在 127.0.0.1:8080 启动服务器。用键鼠操作游戏，观察 WebSocket 回包和页面。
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
  // B 用绝对坐标瞄准，覆盖不支持锁定的浏览器。A 和单机使用真实指针锁定。
  await b.evaluate(() => { document.querySelector('#game').requestPointerLock = undefined; });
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
  console.log('joined', code);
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
    const deadline = a.state.round.deadline;
    assert.ok(both.every(p => p.state.round.phase === 'buy' && p.state.round.deadline === deadline));
    await wait(() => both.every(p => p.state.round.phase === 'combat'), 'auto start', 12000);
    assert.ok(both.every(p => p.state.round.deadline === deadline + 90000));
    if (i === 1) {
      assert.equal(a.state.match.money, 150);
      assert.equal(b.state.player.armorLeft, 50);
      await b.keyboard.press('Escape');
      await b.waitForSelector('#pause-note');
      await b.keyboard.down('s');
      await pistolReload(a);
      assert.equal(b.state.player.y, 4.5);
      assert.equal(b.state.targets[0].dead, false);
      await b.keyboard.up('s');
      await b.keyboard.press('Escape');
      await b.locator('#pause').waitFor({ state: 'hidden' });
      await move(a, 'w', 'y', 11);
      await move(a, 'd', 'x', 16);
      await a.getByText(/按住 E 安放/).waitFor();
      await a.keyboard.down('e');
      await wait(() => b.state.round.bomb, 'plant');
      await a.keyboard.up('e');
      assert.equal(a.state.round.bomb.site.name, 'A');
      assert.equal(a.state.match.money, 450);
      await b.getByText('C4 · A 点', { exact: true }).waitFor();
      assert.match(await b.textContent('#clock'), /^00:(40|39)$/);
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
  await b.getByText(/联机对局仍在进行/).waitFor();
  await b.click('#quit');
  await a.getByText(/对手已离开/).waitFor();
  await a.click('#back');
  for (const p of both) {
    await p.waitForSelector('#menu');
    await p.close();
  }
  console.log('PvP, rematch, disconnect OK');
}

async function pistolReload(page) {
  await page.mouse.click(570, 420);
  await page.waitForFunction(() => document.querySelector('#hud-ammo').textContent === '11');
  const magazine = page.locator('#magazine');
  assert.equal(await magazine.getAttribute('aria-valuenow'), '11');
  assert.equal(await magazine.getAttribute('aria-valuemax'), '12');
  await page.keyboard.press('r');
  const ring = page.locator('#reload-ring');
  await ring.waitFor();
  assert.equal(await page.textContent('#reload-label'), '换弹中');
  const initial = Number(await ring.getAttribute('aria-valuenow'));
  if (await page.evaluate(() => !!document.pointerLockElement)) {
    const cursor = () => ring.evaluate(el => [parseFloat(el.style.left), parseFloat(el.style.top)]);
    const motion = (dx, dy) => page.evaluate(([movementX, movementY]) => {
      document.pointerLockElement.dispatchEvent(new MouseEvent('mousemove', {
        bubbles: true, clientX: 0, clientY: 0, movementX, movementY
      }));
    }, [dx, dy]);
    const [x, y] = await cursor();
    await motion(-1280, -800);
    await motion(-640, -400);
    await motion(12, -9);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await cursor(), [x + 12, y - 9], '锁定时忽略回中跳变，正常相对位移只累加一次');
  }
  await delay(900);
  const middle = Number(await ring.getAttribute('aria-valuenow'));
  assert.ok(initial < 25 && middle > 30 && middle < 90);
  await ring.waitFor({ state: 'hidden' });
  assert.equal(await page.textContent('#hud-ammo'), '12');
  assert.equal(await page.textContent('#reserve'), ' / 35');
  assert.equal(await magazine.getAttribute('aria-valuenow'), '12');
  console.log('pistol reload', initial, middle, 'done');
}

async function idleSolo(browser) {
  const page = await open(browser, file);
  await page.click('#solo');
  await page.getByText('准备', { exact: true }).waitFor();
  assert.equal(await page.textContent('#clock'), '00:07');
  assert.equal(await page.textContent('#money'), '$800');
  await page.mouse.click(510, 410);
  await page.waitForFunction(() => document.pointerLockElement?.id === 'game' &&
    document.querySelector('#lock-hint').hidden);
  // 模拟浏览器吞掉 Esc 后只发出解锁事件。
  await page.evaluate(() => document.exitPointerLock());
  await page.waitForSelector('#pause');
  await page.keyboard.press('0');
  await page.keyboard.press('m');
  assert.equal(await page.textContent('#volume-value'), '静音');
  await page.focus('#volume');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.textContent('#volume-value'), '69%');
  await delay(1150);
  assert.equal(await page.textContent('#clock'), '00:07');
  await page.click('#resume');
  await page.locator('#pause').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.pointerLockElement?.id === 'game');
  assert.equal(await page.textContent('#hud-weapon'), '手枪');
  await page.getByText('战斗', { exact: true }).waitFor({ timeout: 12000 });
  assert.equal(await page.textContent('#clock'), '01:30');
  assert.equal(await page.isVisible('#money'), false);
  assert.equal(await page.locator('#killfeed, #help, #ttk, #hud-speed, #hud-fps, #network').count(), 0);
  await pistolReload(page);
  await page.keyboard.press('Escape');
  await page.uncheck('#lock-enabled');
  await page.click('#resume');
  await page.mouse.click(610, 380);
  await page.waitForFunction(() => document.querySelector('#hud-ammo').textContent === '11');
  assert.equal(await page.evaluate(() => !!document.pointerLockElement), false);
  await page.keyboard.press('Escape');
  await page.click('#quit');
  await page.waitForSelector('#menu');
  await page.close();
}

async function solo(browser) {
  const page = await open(browser, file);
  await page.keyboard.press('f');
  await page.keyboard.press('g');
  await page.click('#solo');
  await buy(page, '6');
  await page.waitForSelector('#defense.mine');
  await page.locator('#hint').filter({ hasText: '困难 · B 商店' }).waitFor();
  assert.equal(await page.textContent('#armor'), '50');
  assert.equal(await page.textContent('#money'), '$150');
  await page.keyboard.press('b');
  await page.waitForSelector('#shop');
  await page.locator('#buy-clock').filter({ hasText: '00:05' }).waitFor();
  await page.getByText('战斗', { exact: true }).waitFor({ timeout: 12000 });
  assert.equal(await page.isVisible('#shop'), false);
  await page.keyboard.down('s');
  await delay(1150);
  await page.keyboard.up('s');
  await page.waitForSelector('#banner', { timeout: 65000 });
  console.log('solo', await page.textContent('#banner-reason'), await page.textContent('#defense'));
  await page.getByText(/第 2 回合 · B 商店/).waitFor();
  await buy(page, '5');
  await page.keyboard.press('1');
  await page.getByText('手枪', { exact: true }).waitFor();
  await page.keyboard.press('5');
  await page.getByText('散弹枪', { exact: true }).waitFor();
  await page.getByText('战斗', { exact: true }).waitFor({ timeout: 12000 });
  await page.mouse.click(550, 430);
  await delay(950);
  await page.mouse.click(550, 430);
  await page.waitForFunction(() => document.querySelector('#hud-ammo').textContent === '4');
  await page.keyboard.press('r');
  for (const ammo of ['4', '5']) {
    await page.waitForFunction(expected => {
      const ring = document.querySelector('#reload-ring');
      return !ring.hidden && Number(ring.getAttribute('aria-valuenow')) > 40 &&
        document.querySelector('#hud-ammo').textContent === expected;
    }, ammo);
  }
  await page.locator('#reload-ring').waitFor({ state: 'hidden' });
  assert.equal(await page.textContent('#hud-ammo'), '6');
  assert.equal(await page.textContent('#reserve'), ' / 16');
  console.log('shotgun reload OK');
  await page.close();
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    await Promise.all([pvp(browser), solo(browser), idleSolo(browser)]);
    assert.deepEqual(errors, []);
    console.log('No page errors');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
