'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGame, SITES, spreadDegFor, pistolIndex } = require('../../prototype/core');
const cfg = require('../../prototype/config');
const full = require('../../bomb_defuse_config.json');

// 测试以战斗开始为 0，负时间用于准备阶段购买。
const buyMs = cfg.round.buyTimeSec * 1000;
const duel = () => createGame({ pvp: true, now: -buyMs });
function start(game) {
  game.step(0, 0);
  assert.equal(game.round.phase, 'combat');
}
function input(game, i, now, keys = [], props = {}) {
  game.command(i, { type: 'input', keys, aim: 0, ...props }, now);
}
function place(p, pos) {
  p.x = pos.x;
  p.y = pos.y;
}

test('运行配置与完整配置的对应字段一致', () => {
  for (const [group, values] of Object.entries(cfg)) {
    for (const [key, value] of Object.entries(values)) assert.deepEqual(value, full[group][key]);
  }
});

test('单机和联机均固定准备 7 秒，忽略旧版提前准备指令，到时自动开战', () => {
  assert.equal(buyMs, 7000);
  for (const pvp of [false, true]) {
    const g = createGame({ pvp, now: 123 });
    const end = 123 + buyMs;
    g.players.forEach((_, i) => g.command(i, { type: 'ready' }, 124));
    g.step(end - 1, 0);
    assert.equal(g.round.phase, 'buy');
    assert.equal(g.round.deadline, end);
    g.step(end, 0);
    assert.equal(g.round.phase, 'combat');
    assert.equal(g.round.deadline, end + cfg.round.combatTimeSec * 1000);
  }
});

test('服务端拒绝越权输入、非法购买、未持有的武器和超时购买', () => {
  const g = createGame({ pvp: true });
  const [a, b] = g.players;
  for (const index of [3, 77, -1, '5', {}, null]) g.command(0, { type: 'buy', index }, 1);
  g.command(0, { type: 'side' }, 2);
  g.command(0, { type: 'buy', index: 5 }, buyMs);
  assert.equal(a.side, 'attack');
  assert.equal(a.money, 800);
  g.step(buyMs, 0);
  g.command(0, { type: 'buy', index: 5 }, buyMs + 1);
  g.command(0, { type: 'switch', index: 3 }, buyMs + 2);
  for (let i = 0; i < 50; i++) input(g, 0, buyMs + 3, ['KeyD'], { x: 42, hp: 999, money: 999, index: 1 });
  g.step(buyMs + 33, 1 / 30);
  assert.equal(a.weaponIndex, pistolIndex);
  assert.equal(a.money, 800);
  assert.equal(a.hp, 100);
  assert.ok(a.x > 7 && a.x < 7.21);
  assert.equal(b.x, 19.5);
  assert.equal(g.view(0).targets.length, 1);
});

test('墙体阻挡移动、射击和出拳，静步、奔跑和蹲行使用对应精度', () => {
  const g = duel();
  const [a, b] = g.players;
  start(g);
  place(a, { x: 21.3, y: 6 });
  place(b, { x: 22.7, y: 6 });
  input(g, 0, 1, ['KeyD'], { clicked: true });
  g.step(1, 1 / 30);
  assert.ok(a.x <= 21.3);
  assert.equal(b.hp, 100);
  assert.equal(spreadDegFor('sprint', a), 8);
  assert.equal(spreadDegFor('walk', a), 0.4);
  assert.equal(spreadDegFor('crouch', a), 0.4);
  g.command(0, { type: 'switch', index: -1 }, 2);
  input(g, 0, 2, [], { held: true });
  g.step(2, 0);
  assert.equal(b.hp, 100);
  a.y = b.y = 11;
  g.step(451, 0);
  assert.equal(b.hp, 100);
  g.step(452, 0);
  assert.equal(b.hp, 60);
  assert.equal(a.stats.at(-1).hits, 1);
});

test('双方独立扣甲、击杀奖励、阵亡丢枪和存活补弹', () => {
  const g = duel();
  const [a, b] = g.players;
  for (const p of [a, b]) p.money = 5000;
  for (const i of [0, 1]) {
    for (const index of [5, 5, 3]) g.command(i, { type: 'buy', index }, -1);
    assert.equal(g.players[i].money, 1450);
  }
  start(g);
  place(b, { x: 8, y: 28 });
  input(g, 1, 1, [], { held: true, aim: Math.PI });
  g.step(1, 0);
  assert.equal(a.hp, 80.5);
  assert.equal(a.armorLeft, 30.5);
  input(g, 1, 2);
  input(g, 0, 2, [], { held: true });
  for (let t = 2; t <= 302; t += 100) g.step(t, 0);
  assert.equal(g.match.attack, 1);
  assert.equal(a.money, 4750);
  assert.equal(b.money, 3350);
  g.step(g.round.deadline, 0);
  assert.equal(a.armorLeft, 30.5);
  assert.equal(a.weaponIndex, 3);
  assert.equal(a.ammoState[3].ammo, 30);
  assert.equal(a.hp, 100);
  assert.deepEqual(b.owned, [pistolIndex]);
  assert.equal(b.armorLeft, 0);
});

test('散弹枪逐发装填，切枪中断，手枪换弹和射击冷却', () => {
  const g = duel();
  const a = g.players[0];
  a.money = 2000;
  g.command(0, { type: 'buy', index: 4 }, -1);
  g.command(0, { type: 'switch', index: pistolIndex }, -1);
  assert.equal(g.view(0).player.weaponIndex, pistolIndex);
  g.command(0, { type: 'switch', index: 4 }, -1);
  assert.equal(g.view(0).player.weaponIndex, 4);
  start(g);
  input(g, 0, 1, [], { clicked: true });
  g.step(1, 0);
  g.command(0, { type: 'reload' }, 2);
  assert.equal(g.view(0).player.reloadEnd, 502);
  g.step(502, 0);
  assert.equal(a.ammoState[4].ammo, 6);
  assert.equal(a.ammoState[4].reserve, 17);
  input(g, 0, 1000, [], { clicked: true });
  g.step(1000, 0);
  g.command(0, { type: 'reload' }, 1001);
  g.command(0, { type: 'switch', index: 0 }, 1002);
  for (const now of [1003, 1004]) {
    input(g, 0, now, [], { clicked: true });
    g.step(now, 0);
  }
  g.command(0, { type: 'reload' }, 1005);
  assert.equal(g.view(0).player.reloadEnd, 3005);
  g.step(3005, 0);
  assert.equal(g.view(0).player.reloading, false);
  assert.equal(a.ammoState[4].ammo, 5);
  assert.equal(a.ammoState[0].ammo, 12);
  assert.equal(a.ammoState[0].reserve, 35);
});

test('B 点读条松开中断，拆除恰好到期判爆炸，败方存活也保枪', () => {
  const g = duel();
  const [a, b] = g.players;
  b.money = 3000;
  g.command(1, { type: 'buy', index: 3 }, -1);
  start(g);
  for (const p of [a, b]) place(p, SITES[1]);
  input(g, 0, 1, ['KeyE']);
  g.step(1, 0);
  input(g, 0, 2900);
  input(g, 0, 3000, ['KeyE']);
  g.step(3000, 0);
  g.step(5999, 0);
  assert.equal(g.round.bomb, null);
  g.step(6000, 0);
  assert.equal(a.money, 1100);
  assert.equal(g.round.deadline, 46000);
  input(g, 1, 39000, ['KeyE']);
  g.step(39000, 0);
  g.step(46000, 0);
  assert.equal(a.resultInfo.reason, 'explode');
  assert.equal(a.money, 4600);
  g.step(51000, 0);
  assert.equal(b.weaponIndex, 3);
});

test('超时连败补偿、4–4 加时装备与终局', () => {
  const g = duel();
  const [a, b] = g.players;
  for (const loss of [1900, 2400, 2900, 3400]) {
    a.money = 0;
    g.step(g.round.deadline, 0);
    g.step(g.round.deadline, 0);
    assert.equal(a.money, loss);
    assert.equal(a.resultInfo.reason, 'timeout');
    g.step(g.round.deadline, 0);
  }
  for (let i = 1; i <= 4; i++) {
    const now = g.round.deadline;
    g.step(now, 0);
    place(a, SITES[0]);
    input(g, 0, now, ['KeyE']);
    g.step(now, 0);
    g.step(now + 3000, 0);
    g.step(g.round.deadline, 0);
    assert.equal(a.losses, 0);
    assert.equal(g.match.attack, i);
    g.step(g.round.deadline, 0);
  }
  assert.equal(g.round.overtime, true);
  for (const p of [a, b]) {
    assert.equal(p.money, 10000);
    assert.deepEqual(p.owned, [0, 3]);
  }
  for (let i = 0; i < 3; i++) g.step(g.round.deadline, 0);
  assert.equal(g.match.defense, 5);
  assert.equal(g.round.phase, 'finished');
});

test('单机选边、难度、AI 持包和巡逻', () => {
  const g = createGame({ now: -buyMs });
  assert.equal(g.view(0).targets.length, 2);
  g.command(0, { type: 'side' }, -1);
  g.command(0, { type: 'difficulty', value: 'hard' }, -1);
  assert.equal(g.match.difficulty, 'hard');
  assert.equal(g.round.carrier, g.view(0).targets[0]);
  start(g);
  place(g.players[0], { x: 40, y: 30 });
  for (let t = 33; t < 14000; t += 33) g.step(t, 0.033);
  assert.equal(g.round.bomb.site.name, 'A');
  g.step(g.round.deadline, 0);
  assert.equal(g.match.attack, 1);
});
