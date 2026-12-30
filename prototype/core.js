// 同一份规则用于浏览器单机和 Node 对局。时间由调用者提供（毫秒），dt 单位为秒。
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./config.js'));
  else root.BombCore = factory(root.GAME_CONFIG);
})(globalThis, CFG => {
  'use strict';

  // ---------------------------------------------------------------- utils
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const approach = (v, target, delta) => {
    if (v < target) return Math.min(v + delta, target);
    if (v > target) return Math.max(v - delta, target);
    return v;
  };
  const deg2rad = (d) => (d * Math.PI) / 180;

  // ---------------------------------------------------------------- world
  const WORLD = { w: CFG.map.sizeMeters[0], h: CFG.map.sizeMeters[1] };

  const WALLS = [
    // 边界
    { x: -1, y: -1, w: WORLD.w + 2, h: 1 },
    { x: -1, y: WORLD.h, w: WORLD.w + 2, h: 1 },
    { x: -1, y: -1, w: 1, h: WORLD.h + 2 },
    { x: WORLD.w, y: -1, w: 1, h: WORLD.h + 2 },
    // 相邻双包点之间的隔墙，中间留 3.5m 通道
    { x: 21.75, y: 4.0, w: 0.5, h: 5.25 },
    { x: 21.75, y: 12.75, w: 0.5, h: 7.25 },
    // 掩体
    { x: 9.0, y: 18.0, w: 2.0, h: 2.0 },
    { x: 14.0, y: 23.0, w: 3.0, h: 1.2 },
    { x: 24.0, y: 22.0, w: 1.5, h: 1.5 },
    { x: 33.0, y: 16.0, w: 2.5, h: 1.0 },
    { x: 30.0, y: 26.0, w: 2.0, h: 2.0 },
    { x: 11.0, y: 7.0, w: 1.5, h: 1.5 },
    { x: 36.0, y: 6.0, w: 1.2, h: 3.0 }
  ];

  const SITES = [
    { name: 'A', x: 16, y: 11, r: CFG.map.siteRadiusM },
    { name: 'B', x: 16 + CFG.map.siteCenterDistanceM, y: 11, r: CFG.map.siteRadiusM }
  ];

  // ---------------------------------------------------------------- player
  const spawn = {
    x: 7,
    y: 28,
    r: 0.45,
    vx: 0,
    vy: 0,
    speed: 0,
    aim: 0,
    shotIndex: 0,
    lastShotAt: -1e9,
    recoveryAcc: 0,
    nextPunchAt: 0,
    reloading: false,
    reloadEnd: 0,
    reloadShell: -1,
    muzzleFlash: 0
  };

  const defenseSpawn = { x: 19.5, y: 4.5 };
  const { melee } = CFG;
  const pistolIndex = CFG.weapons.findIndex(w => w.id === 'pistol');
  const freshAmmo = w => ({ ammo: w.mag, reserve: w.reserve, nextFireAt: 0 });

  const MAX_HP = 100;
  const ai = CFG.ai;
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const { economy, round: times } = CFG;
  const items = [...CFG.weapons, ...CFG.armor];

  const commands = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyC', 'KeyE',
    'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight']);
  const gunFor = p => CFG.weapons[p.weaponIndex] ?? p.gun;
  const ammoFor = p => p.input ? p.ammoState[p.weaponIndex] : p.ammoState;
  const opponentsOf = side => side === 'attack' ? 'defense' : 'attack';

  function getState(keys) {
    // 原型用 C 代替 Ctrl：浏览器会拦截 Ctrl+W
    const crouch = keys.has('KeyC') || keys.has('ControlLeft') || keys.has('ControlRight');
    const shift = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const moving = keys.has('KeyW') || keys.has('KeyA') || keys.has('KeyS') || keys.has('KeyD');
    if (crouch) return 'crouch';
    if (!moving) return 'idle';
    if (shift) return 'walk';
    return 'sprint';
  }

  function itemStatus(player, i, money = player.money) {
    const item = items[i];
    const equipped = item.armorValue ? player.armor?.id === item.id && player.armorLeft === item.armorValue : player.owned.includes(i);
    const blocked = item.armorValue && player.armor?.armorValue > item.armorValue;
    if (equipped) return '已装备';
    if (blocked) return '已有更强护甲';
    if (item.price > money) return '余额不足';
    return '';
  }

  function actionSite(player, round) {
    const near = (point, radius) => distance(point, player) <= radius;
    if (player.dead) return;
    if (player.side === 'attack' && !round.bomb) return SITES.find(s => near(s, s.r));
    if (player.side === 'defense' && round.bomb && near(round.bomb, CFG.map.defuseRadiusM)) {
      return round.bomb.site;
    }
  }

  // ---------------------------------------------------------------- movement
  function moveWithCollision(p, dx, dy) {
    p.x += dx;
    resolveCollision(p);
    p.y += dy;
    resolveCollision(p);
    p.x = clamp(p.x, p.r, WORLD.w - p.r);
    p.y = clamp(p.y, p.r, WORLD.h - p.r);
  }

  function resolveCollision(p) {
    for (const w of WALLS) {
      const cx = clamp(p.x, w.x, w.x + w.w);
      const cy = clamp(p.y, w.y, w.y + w.h);
      let ddx = p.x - cx;
      let ddy = p.y - cy;
      const d2 = ddx * ddx + ddy * ddy;
      if (d2 >= p.r * p.r) continue;

      if (d2 > 1e-9) {
        const d = Math.sqrt(d2);
        const push = p.r - d;
        p.x += (ddx / d) * push;
        p.y += (ddy / d) * push;
      } else {
        // 圆心在矩形内：沿最小穿透轴推出
        const left = p.x - w.x;
        const right = w.x + w.w - p.x;
        const top = p.y - w.y;
        const bottom = w.y + w.h - p.y;
        const m = Math.min(left, right, top, bottom);
        if (m === left) p.x = w.x - p.r;
        else if (m === right) p.x = w.x + w.w + p.r;
        else if (m === top) p.y = w.y - p.r;
        else p.y = w.y + w.h + p.r;
      }
    }
  }

  function updateMovement(player, dt) {
    const keys = player.input.keys;
    const state = getState(keys);
    const speed = CFG.movement.modes[state].speedMps;

    let dx = 0;
    let dy = 0;
    if (keys.has('KeyW')) dy -= 1;
    if (keys.has('KeyS')) dy += 1;
    if (keys.has('KeyA')) dx -= 1;
    if (keys.has('KeyD')) dx += 1;
    const len = Math.hypot(dx, dy);
    if (len > 0) {
      dx /= len;
      dy /= len;
    }

    const accel = 60;
    player.vx = approach(player.vx, dx * speed, accel * dt);
    player.vy = approach(player.vy, dy * speed, accel * dt);
    moveWithCollision(player, player.vx * dt, player.vy * dt);
    player.speed = Math.hypot(player.vx, player.vy);
  }

  // ---------------------------------------------------------------- shooting
  function shotLevel(state, actor) {
    const profile = CFG.accuracy.stateProfiles[state][gunFor(actor).class];
    return profile[Math.min(actor.shotIndex, profile.length - 1)];
  }

  function spreadDegFor(state, actor) {
    const w = gunFor(actor);
    if (!w) return 0;
    if (w.class === 'shotgun') {
      return CFG.accuracy.shotgun.spreadDeg * CFG.accuracy.shotgun.stateMultiplier[state];
    }
    return CFG.accuracy.levelToSpreadDeg[shotLevel(state, actor)];
  }

  function rayCircle(ox, oy, dx, dy, cx, cy, r) {
    const ex = ox - cx;
    const ey = oy - cy;
    const b = ex * dx + ey * dy;
    const c = ex * ex + ey * ey - r * r;
    const disc = b * b - c;
    if (disc < 0) return null;
    const sq = Math.sqrt(disc);
    let t = -b - sq;
    if (t < 0) t = -b + sq;
    return t >= 0 ? t : null;
  }

  function rayAabb(ox, oy, dx, dy, box) {
    let tmin = -Infinity;
    let tmax = Infinity;

    if (Math.abs(dx) < 1e-9) {
      if (ox < box.x || ox > box.x + box.w) return null;
    } else {
      let t1 = (box.x - ox) / dx;
      let t2 = (box.x + box.w - ox) / dx;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
    }

    if (Math.abs(dy) < 1e-9) {
      if (oy < box.y || oy > box.y + box.h) return null;
    } else {
      let t1 = (box.y - oy) / dy;
      let t2 = (box.y + box.h - oy) / dy;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
    }

    if (tmax < 0 || tmin > tmax) return null;
    return tmin >= 0 ? tmin : tmax;
  }

  // 距离衰减：fullM 内满伤，minM 外 minRatio，中间线性插值
  function computeDamage(baseDamage, distance, falloff) {
    if (!falloff) return baseDamage;
    if (distance <= falloff.fullM) return baseDamage;
    if (distance >= falloff.minM) return baseDamage * falloff.minRatio;
    const t = (distance - falloff.fullM) / (falloff.minM - falloff.fullM);
    return baseDamage * (1 - t * (1 - falloff.minRatio));
  }

  // ---------------------------------------------------------------- enemy AI
  // 用掩体外扩后的四角作航点。视线只检查原墙，移动路径还要给碰撞半径留空间。
  const botRadius = ai.radiusM;
  const obstacles = WALLS.slice(4).map(w => ({
    x: w.x - botRadius, y: w.y - botRadius,
    w: w.w + 2 * botRadius, h: w.h + 2 * botRadius
  }));
  const corners = obstacles.flatMap(w => [w.x - 0.05, w.x + w.w + 0.05].flatMap(x =>
    [w.y - 0.05, w.y + w.h + 0.05].map(y => ({ x, y }))));

  function clearSegment(a, b, boxes) {
    return !boxes.some(box => {
      const t = rayAabb(a.x, a.y, b.x - a.x, b.y - a.y, box);
      return t !== null && t <= 1;
    });
  }

  // 仅在目标变化时寻路。缓存静态航点之间的可见边，按实际距离选最短路。
  const edges = new Map(corners.map(a => [a, corners.filter(b => a !== b && clearSegment(a, b, obstacles))]));
  function findRoute(start, goal) {
    if (clearSegment(start, goal, obstacles)) return [goal];
    const pending = new Set([...corners, goal]);
    const cost = new Map([[start, 0]]);
    const previous = new Map();
    let node = start;
    while (node && node !== goal) {
      const neighbors = node === start ? corners.filter(p => clearSegment(start, p, obstacles))
        : edges.get(node);
      const next = clearSegment(node, goal, obstacles) ? [...neighbors, goal] : neighbors;
      for (const p of next) {
        const d = cost.get(node) + distance(node, p);
        if (d < (cost.get(p) ?? Infinity)) {
          cost.set(p, d);
          previous.set(p, node);
        }
      }
      node = null;
      for (const p of pending) {
        if (cost.get(p) < (cost.get(node) ?? Infinity)) node = p;
      }
      pending.delete(node);
    }
    const path = [];
    for (let p = node; p && p !== start; p = previous.get(p)) path.unshift(p);
    return path;
  }

  const patrols = SITES.map((site, i) => [
    { x: site.x + (i ? 2 : -2), y: site.y + 2.5 },
    { x: site.x + (i ? -4 : 4), y: site.y },
    { x: site.x, y: site.y - 2 }
  ]);

  function sound(p, name, options) {
    if (p.events) p.events.push({ type: 'sound', name, options });
  }

  function switchWeapon(player, idx) {
    player.weaponIndex = idx;
    player.reloading = false;
    player.muzzleFlash = 0;
    player.shotIndex = 0;
    sound(player, 'switchWeapon');
  }

  function equipGun(p, idx) {
    p.owned = [pistolIndex, idx];
    switchWeapon(p, idx);
  }

  function credit(p, amount) {
    const before = p.money;
    p.money = Math.min(economy.maxMoney, before + amount);
    return p.money - before;
  }

  function clearInput(p) {
    p.input = { keys: new Set(), held: false, clicked: false };
    p.action = null;
  }

  function startReload(now, actor) {
    const w = gunFor(actor);
    const st = ammoFor(actor);
    if (actor.reloading || st.ammo >= w.mag || st.reserve <= 0) return;
    actor.reloading = true;
    sound(actor, 'reloadStart', { weapon: w.id });
    // 散弹枪：逐发装填；其他武器：整体 reloadSec
    if (w.reloadPerShellSec && st.ammo < w.mag) {
      actor.reloadEnd = now + w.reloadPerShellSec * 1000;
      actor.reloadShell = st.ammo; // 当前装填进度（弹匣已有）
    } else {
      actor.reloadEnd = now + w.reloadSec * 1000;
      actor.reloadShell = -1;
    }
  }

  function updateGun(actor, now, dt) {
    const w = gunFor(actor);
    const st = ammoFor(actor);
    // 精度恢复：停火 0.4s 后每 0.1s 回一挡
    if (now - actor.lastShotAt > CFG.accuracy.recoveryDelaySec * 1000) {
      actor.recoveryAcc += dt;
      const step = 1 / CFG.accuracy.recoveryLevelsPerSec;
      while (actor.recoveryAcc >= step && actor.shotIndex > 0) {
        actor.shotIndex -= 1;
        actor.recoveryAcc -= step;
      }
    } else {
      actor.recoveryAcc = 0;
    }

    // 换弹：散弹逐发，其他整体
    if (actor.reloading && now >= actor.reloadEnd) {
      if (w.reloadPerShellSec && actor.reloadShell >= 0) {
        // 散弹逐发装填
        actor.reloadShell += 1;
        st.ammo += 1;
        st.reserve -= 1;
        sound(actor, 'shell');
        if (actor.reloadShell >= w.mag || st.reserve <= 0) {
          actor.reloading = false;
          sound(actor, 'reloadEnd');
        } else {
          actor.reloadEnd = now + w.reloadPerShellSec * 1000;
        }
      } else {
        // 其他武器整体装填
        const need = w.mag - st.ammo;
        const take = Math.min(need, st.reserve);
        st.ammo += take;
        st.reserve -= take;
        actor.reloading = false;
        sound(actor, 'reloadEnd');
      }
    }
  }

  function createGame({ now = 0, pvp = false, side = 'attack', difficulty: level = ai.defaultDifficulty } = {}) {
    const match = { attack: 0, defense: 0, difficulty: level };
    const difficulty = () => ai.difficulty[match.difficulty];
    const players = (pvp ? ['attack', 'defense'] : [side]).map((side, i) => ({
      name: i ? '玩家 B' : '玩家 A', side, money: economy.startMoney, losses: 0, events: [],
      stats: [...CFG.weapons, melee].map(() => ({ kills: 0, damage: 0, hits: 0, shots: 0, lastTTK: null }))
    }));
    // 只有单机使用 player 和 targets 作为 AI 的对手与队伍。
    const player = players[0];
    const targets = [];
    function enemies(p) {
      if (pvp) return [players[p === player ? 1 : 0]];
      return p === player ? targets : [player];
    }
    let round;

    function startRound(now) {
      const number = match.attack + match.defense + 1;
      const overtime = match.attack === CFG.match.roundsToWin - 1 && match.defense === match.attack;
      round = {
        number, overtime, phase: 'buy', deadline: now + times.buyTimeSec * 1000,
        bomb: null, botAction: null, enemySite: SITES[(number - 1) % SITES.length]
      };
      const carry = number > 1 && !overtime;
      for (const p of players) {
        clearInput(p);
        if (!carry || p.dead) {
          p.owned = [pistolIndex];
          p.armor = null;
          p.armorLeft = 0;
          p.weaponIndex = pistolIndex;
        } else if (!gunFor(p)) {
          p.weaponIndex = p.owned.find(i => i !== pistolIndex) ?? pistolIndex;
        }
        Object.assign(p, spawn, { hp: MAX_HP, dead: false, lastHitAt: -1e9, revealUntil: 0,
          ready: false, ammoState: CFG.weapons.map(freshAmmo), result: '', resultInfo: null });
        if (p.side === 'defense') Object.assign(p, defenseSpawn);
        if (overtime) {
          p.money = CFG.match.overtime.startMoney;
          if (CFG.match.overtime.loadout === 'long-gun') equipGun(p, CFG.weapons.findIndex(w => w.id === 'rifle'));
        }
      }
      if (!pvp) deployTeams(carry);
    }

    function startCombat(now) {
      round.phase = 'combat';
      round.deadline = now + times.combatTimeSec * 1000;
      for (const p of players) {
        clearInput(p);
        sound(p, 'roundStart');
      }
    }

    function settle(winner, reason, now) {
      if (round.phase !== 'combat') return;
      round.botAction = null;
      round.phase = 'result';
      round.deadline = now + times.endTimeSec * 1000;
      match[winner]++;
      round.matchOver = match[winner] >= CFG.match.roundsToWin;
      for (const p of players) {
        clearInput(p);
        p.reloading = false;
        p.vx = p.vy = p.speed = 0;
        const won = winner === p.side;
        const before = p.money;
        if (won) {
          p.losses = 0;
          if (reason === 'defuse') credit(p, economy.defuseReward);
          // 配置没有独立的守时奖金，沿用常规歼灭胜利奖金。
          credit(p, reason === 'explode' ? economy.winBombExplode :
            reason === 'defuse' ? economy.winDefuse : economy.winElimination);
        } else {
          credit(p, Math.min(economy.lossCap, economy.lossBase + p.losses * economy.lossStreakStep));
          p.losses++;
        }
        const reasons = { explode: 'C4 爆炸', defuse: 'C4 已拆除', timeout: '超时未安放', elimination: '全歼敌人' };
        const detail = !won && reason === 'elimination' ? '你已阵亡' : reasons[reason];
        const reward = p.money - before;
        p.result = `${won ? '胜利' : '失败'} · ${detail} · +$${reward}`;
        const outcomeLabels = {
          elimination: won ? '全歼敌方' : '我方被全歼',
          explode: 'C4 爆炸', defuse: 'C4 已拆除', timeout: '超时未安放'
        };
        p.resultInfo = {
          won, winner, reason,
          title: won ? '回合胜利' : '回合失败',
          detail: outcomeLabels[reason],
          winnerName: winner === 'attack' ? '进攻方' : '防守方',
          reward,
          matchOver: round.matchOver
        };
        p.events.push({ type: 'result' });
      }
    }

    function plant(site, position, now) {
      round.carrier = null;
      round.bomb = { x: position.x, y: position.y, site };
      round.deadline = now + times.c4TimerSec * 1000;
      for (const p of players) {
        p.action = null;
        if (p.side === 'attack') credit(p, economy.plantReward);
        p.events.push({ type: 'plant', site: site.name });
      }
    }

    function updateRound(now) {
      if (round.phase === 'result' && now >= round.deadline) {
        if (round.matchOver) round.phase = 'finished';
        else startRound(now);
      }
      if (round.phase === 'buy' && now >= round.deadline) startCombat(round.deadline);
      if (round.phase !== 'combat') return;

      // 双方读条互斥，按完成时间和截止时间的先后顺序结算。
      const job = round.botAction;
      if (job && now >= job.end && job.end < round.deadline) {
        round.botAction = null;
        if (round.bomb) return settle('defense', 'defuse', now);
        plant(job.site, job.bot, job.end);
      }
      for (const p of players) {
        const site = actionSite(p, round);
        const input = p.input;
        if (!input.keys.has('KeyE') || p.action?.site !== site) p.action = null;
        if (input.keys.has('KeyE') && site && !p.action) {
          const duration = (round.bomb ? times.defuseTimeSec : times.plantTimeSec) * 1000;
          p.action = { site, start: now, end: now + duration };
          p.reloading = false;
          input.held = input.clicked = false;
        }
        const a = p.action;
        if (a && now >= a.end && a.end < round.deadline) {
          if (round.bomb) return settle('defense', 'defuse', now);
          plant(a.site, p, a.end);
        }
      }
      if (now >= round.deadline) {
        if (round.bomb) settle('attack', 'explode', now);
        else settle('defense', 'timeout', now);
      }
    }

    // 键盘和网络走同一操作入口。输入频率不会增加模拟步数。
    function command(index, msg, now) {
      const p = players[index];
      if (!p || !msg || now >= round.deadline || p.dead) return;
      const i = msg.index;
      if (round.phase === 'buy') {
        if (msg.type === 'ready') {
          p.ready = true;
          if (players.every(q => q.ready)) startCombat(now);
        } else if (msg.type === 'buy' && Number.isInteger(i) && items[i] && !itemStatus(p, i)) {
          const item = items[i];
          p.money -= item.price;
          if (item.armorValue) {
            p.armor = item;
            p.armorLeft = item.armorValue;
            sound(p, 'uiClick');
          } else equipGun(p, i);
        } else if (!pvp && round.number === 1) {
          if (msg.type === 'side') {
            p.side = opponentsOf(p.side);
            deployTeams();
          }
          if (msg.type === 'difficulty' && Object.hasOwn(ai.difficulty, msg.value)) match.difficulty = msg.value;
        }
        return;
      }
      if (round.phase !== 'combat') return;
      if (msg.type === 'input' && Array.isArray(msg.keys) && Number.isFinite(msg.aim)) {
        p.input.keys = new Set(msg.keys.filter(key => commands.has(key)));
        if (!p.input.keys.has('KeyE')) p.action = null;
        p.aim = clamp(msg.aim, -Math.PI, Math.PI);
        p.input.held = !p.action && msg.held === true;
        p.input.clicked ||= !p.action && msg.clicked === true;
      } else if (!p.action) {
        if (msg.type === 'reload' && gunFor(p)) startReload(now, p);
        if (msg.type === 'switch' && (i === -1 || p.owned.includes(i)) && i !== p.weaponIndex) switchWeapon(p, i);
      }
    }

    function fireOnce(now, actor) {
      const w = gunFor(actor);
      const st = ammoFor(actor);
      if (actor.reloading || now + 1e-6 < st.nextFireAt) return;
      if (st.ammo <= 0) return startReload(now, actor);

      const bot = !actor.input;
      const state = bot ? 'idle' : getState(actor.input.keys); // AI 停步瞄准后才开火
      const rate = bot ? difficulty().fireRateRatio : 1;
      st.ammo -= 1;
      st.nextFireAt = now + 60000 / (w.rpm * rate);
      actor.lastShotAt = now;
      actor.recoveryAcc = 0;
      actor.muzzleFlash = 0.06;
      if (!bot) actor.stats[actor.weaponIndex].shots += 1;
      for (const p of players) {
        if (actor === p) sound(p, 'gunshot', { weapon: w.id });
        else sound(p, 'enemyShot', { weapon: w.id, distance: distance(actor, p) });
      }

      const aim = actor.aim + (bot ? (Math.random() * 2 - 1) * deg2rad(difficulty().aimErrorDeg) : 0);
      const spread = deg2rad(spreadDegFor(state, actor));
      for (let i = 0; i < (w.pellets || 1) && round.phase === 'combat'; i++) {
        castAndHit(actor, aim + (Math.random() * 2 - 1) * spread, w.damagePerPellet ?? w.damage, now);
      }
      if (!w.pellets) actor.shotIndex = Math.min(actor.shotIndex + 1, 3);
      if (st.ammo === 0 && round.phase === 'combat') startReload(now, actor);
    }

    function castAndHit(actor, angle, baseDamage, now) {
      const ox = actor.x;
      const oy = actor.y;
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      const maxDist = 60;

      let bestT = maxDist;
      let hitTarget = null;

      let hitRadius;
      for (const t of enemies(actor)) {
        if (t.dead) continue;
        const radius = t.r * (t.input ? CFG.movement.modes[getState(t.input.keys)].hitboxScale ?? 1 : 1);
        const tt = rayCircle(ox, oy, dx, dy, t.x, t.y, radius);
        if (tt !== null && tt < bestT) {
          bestT = tt;
          hitTarget = t;
          hitRadius = radius;
        }
      }

      for (const w of WALLS) {
        const tt = rayAabb(ox, oy, dx, dy, w);
        if (tt !== null && tt < bestT) {
          bestT = tt;
          hitTarget = null;
        }
      }

      const ex = ox + dx * bestT;
      const ey = oy + dy * bestT;
      for (const p of players) p.events.push({ type: 'trace', x1: ox, y1: oy, x2: ex, y2: ey, life: 0.07, max: 0.07, enemy: actor !== p });
      if (!hitTarget) return;
      // 俯视视角下以射线穿过的小中心圆为头部，双方采用相同倍率和护甲吸收规则。
      const head = rayCircle(ox, oy, dx, dy, hitTarget.x, hitTarget.y, hitRadius * ai.headRadiusRatio) !== null;
      const damage = computeDamage(baseDamage, bestT, gunFor(actor).distanceFalloff);
      if (damage > 0.01) damageTarget(hitTarget, damage, head, ex, ey, now, actor);
    }

    function punch(player, now) {
      if (now < player.nextPunchAt) return;
      player.nextPunchAt = now + melee.cooldownMs;
      player.stats.at(-1).shots++;
      let nearest = null;
      let reach = melee.rangeM;
      for (const t of enemies(player)) {
        if (t.dead) continue;
        const d = distance(player, t);
        if (d > reach) continue;
        const forward = (t.x - player.x) * Math.cos(player.aim) + (t.y - player.y) * Math.sin(player.aim);
        if (forward < d * Math.cos(deg2rad(melee.halfAngleDeg)) || !clearSegment(player, t, WALLS)) continue;
        nearest = t;
        reach = d;
      }
      sound(player, 'punch', { hit: !!nearest });
      if (nearest) damageTarget(nearest, melee.damage, false, nearest.x, nearest.y, now, player);
    }

    function damageTarget(t, raw, head, x, y, now, from) {
      const attack = gunFor(from) ?? melee;
      // 慢射速武器的正常射击间隔可能超过原有的 800 ms 断连阈值。
      const windowMs = attack.rpm ? Math.max(800, 60000 / attack.rpm + 400) : 800;
      if (now - t.lastHitAt > windowMs) t.firstHitAt = now;
      t.lastHitAt = now;
      const total = raw * (head ? ai.headshotMultiplier : 1);
      const absorbed = Math.min(t.armorLeft, total * (t.armor?.absorptionRatio ?? 0));
      t.armorLeft -= absorbed;
      if (t.armorLeft === 0) t.armor = null;
      const damage = total - absorbed;
      t.hp = Math.max(0, t.hp - damage);
      t.dead = t.hp <= 0;
      const hit = { type: 'hit', x, y, head, damage, kill: t.dead, weapon: attack.name };
      if (t.input) {
        from.revealUntil = now + 1000;
        t.events.push({ ...hit, incoming: true, enemy: from.name,
          angle: Math.atan2(from.y - t.y, from.x - t.x) });
        if (t.dead) {
          clearInput(t);
          t.reloading = false;
          t.speed = t.vx = t.vy = 0;
        }
      }
      if (from.input) {
        const s = from.stats.at(from.weaponIndex);
        s.hits++;
        s.damage += damage;
        if (t.dead) {
          s.kills++;
          s.lastTTK = Math.round(now - t.firstHitAt);
          hit.ttk = s.lastTTK;
          hit.reward = credit(from, attack.killReward);
          hit.tx = t.x;
          hit.ty = t.y;
        }
        from.events.push({ ...hit, enemy: t.name });
      }
      if (!t.dead) return;
      if (!t.input) {
        t.state = 'dead';
        if (round.botAction?.bot === t) round.botAction = null;
        if (round.carrier === t) {
          round.carrier = null;
          round.dropped = { x: t.x, y: t.y };
        }
      }
      const winner = from.side ?? opponentsOf(player.side);
      if (enemies(from).every(target => target.dead) && !(round.bomb && winner === 'defense')) {
        settle(winner, 'elimination', now);
      }
    }

    function deployTeams(carry = false) {
      const attacking = player.side === 'defense'; // 从 AI 视角
      player.x = attacking ? defenseSpawn.x : spawn.x;
      player.y = attacking ? defenseSpawn.y : spawn.y;
      const previous = targets.splice(0);
      const defaultGun = CFG.weapons.find(w => w.id === ai.weapon);
      const defaultArmor = CFG.armor.find(a => a.id === ai.armor);
      for (let i = 0; i < ai.enemyCount; i++) {
        const survivor = carry && previous[i] && !previous[i].dead ? previous[i] : null;
        const gun = survivor ? survivor.gun : defaultGun;
        const armor = survivor ? survivor.armor : defaultArmor;
        const armorLeft = survivor ? survivor.armorLeft : (armor?.armorValue ?? 0);
        const home = SITES[i % SITES.length];
        const site = attacking ? round.enemySite : home;
        const patrol = patrols[SITES.indexOf(site)];
        const pos = attacking ? { x: spawn.x + (i % 4) * 2, y: spawn.y + Math.floor(i / 4) * 1.5 }
          : { x: home.x, y: home.y - Math.floor(i / 2) * 1.5 };
        targets.push({
          ...spawn, ...pos, r: botRadius, dead: false, hp: MAX_HP, armor, armorLeft,
          name: `敌人 ${i + 1}`, revealUntil: 0,
          gun, ammoState: freshAmmo(gun), lastHitAt: -Infinity,
          state: attacking ? 'advance' : 'patrol', aim: attacking ? -Math.PI / 2 : Math.PI / 2,
          patrol, waypoint: i % patrol.length, readyAt: 0
        });
      }
      round.carrier = attacking ? targets[0] : null;
      round.dropped = null;
    }

    function moveBot(bot, goal, dt) {
      if (bot.goal !== goal) {
        bot.goal = goal;
        bot.path = findRoute(bot, goal);
      }
      const next = bot.path[0];
      if (!next) return;
      const d = distance(bot, next);
      const step = Math.min(ai.moveSpeedMps * dt, d);
      bot.aim = Math.atan2(next.y - bot.y, next.x - bot.x);
      moveWithCollision(bot, Math.cos(bot.aim) * step, Math.sin(bot.aim) * step);
      if (distance(bot, next) < 0.001) bot.path.shift();
    }

    function chooseBotState(bot, assigned, alone, now, dt) {
      // 读条期间停步且不能开火。完成和死亡分别由回合时钟、伤害处理解除锁定。
      if (round.botAction?.bot === bot) return bot.state;
      if (bot === round.carrier && distance(bot, round.enemySite) <= round.enemySite.r) return 'plant';

      const retaking = player.side === 'attack' && round.bomb && bot === assigned;
      const hasAmmo = bot.ammoState.ammo + bot.ammoState.reserve > 0;
      // 有队友掩护时专心回防，单人回防先处理视野内的威胁。
      if ((!retaking || alone) && hasAmmo && !player.dead &&
          distance(bot, player) <= ai.sightRangeM && clearSegment(bot, player, WALLS)) {
        if (bot.state !== 'aim' && bot.state !== 'fire') bot.readyAt = now + difficulty().reactionMs;
        const diff = Math.atan2(player.y - bot.y, player.x - bot.x) - bot.aim;
        const turn = Math.atan2(Math.sin(diff), Math.cos(diff));
        const step = deg2rad(ai.turnDegPerSec) * dt;
        bot.aim += clamp(turn, -step, step);
        return Math.abs(turn) > step || now < bot.readyAt ? 'aim' : 'fire';
      }
      if (round.dropped && bot === assigned) return 'recover';
      if (retaking) return distance(bot, round.bomb) <= CFG.map.defuseRadiusM ? 'defuse' : 'retake';
      if (bot === round.carrier) return 'advance';
      return round.bomb || player.side === 'defense' ? 'guard' : 'patrol';
    }

    function updateBots(now, dt) {
      const alive = targets.filter(t => !t.dead);
      const objective = round.dropped || (player.side === 'attack' && round.bomb);
      // 同一个目标只指派一名存活队员。阵亡后由最近的队友接手，重新读条。
      if (objective && (!round.assigned || round.assigned.dead)) {
        round.assigned = alive.slice().sort((a, b) => distance(a, objective) - distance(b, objective))[0];
      }
      for (const bot of alive) {
        if (round.phase !== 'combat') break;
        bot.muzzleFlash = Math.max(0, bot.muzzleFlash - dt);
        updateGun(bot, now, dt);
        bot.state = chooseBotState(bot, round.assigned, alive.length === 1, now, dt);
        switch (bot.state) {
          case 'aim': break;
          case 'fire': fireOnce(now, bot); break;
          case 'recover':
            moveBot(bot, round.dropped, dt);
            if (distance(bot, round.dropped) < bot.r) {
              round.carrier = bot;
              round.dropped = null;
              round.assigned = null;
            }
            break;
          case 'advance': moveBot(bot, round.enemySite, dt); break;
          case 'retake': moveBot(bot, round.bomb, dt); break;
          case 'plant':
          case 'defuse': {
            if (round.botAction) break;
            bot.reloading = false;
            const site = round.bomb?.site || round.enemySite;
            const duration = bot.state === 'plant' ? times.plantTimeSec : times.defuseTimeSec;
            round.botAction = { bot, site, end: now + duration * 1000 };
            break;
          }
          case 'patrol':
          case 'guard': {
            const route = round.bomb ? patrols[SITES.indexOf(round.bomb.site)] : bot.patrol;
            const goal = route[bot.waypoint];
            moveBot(bot, goal, dt);
            if (distance(bot, goal) < 0.01) bot.waypoint = (bot.waypoint + 1) % route.length;
            break;
          }
        }
      }
    }

    function updateWeapon(player, now, dt) {
      if (!gunFor(player)) {
        if (player.input.clicked || player.input.held) punch(player, now);
        player.input.clicked = false;
        return;
      }
      updateGun(player, now, dt);
      // 开火
      const w = gunFor(player);
      if (player.input.clicked) {
        player.input.clicked = false;
        if (w.class !== 'auto' || (pvp && !player.input.held)) fireOnce(now, player);
      }
      if (player.input.held && w.class === 'auto') fireOnce(now, player);
    }

    // 先移动双方再判定读条与开火。轮换同一 tick 的先手，避免房主始终优先。
    let turn = 0;
    function step(now, dt, aimAfterMove) {
      if (round.phase === 'combat') {
        for (const p of players) if (!p.dead) updateMovement(p, dt);
      }
      updateRound(now);
      if (aimAfterMove && !pvp) player.aim = aimAfterMove(player);
      for (let i = 0; i < players.length; i++) {
        const p = players[(turn + i) % players.length];
        if (round.phase === 'combat' && !p.dead && !p.action) updateWeapon(p, now, dt);
        if (p.muzzleFlash > 0) p.muzzleFlash -= dt;
      }
      turn = (turn + 1) % players.length;
      if (!pvp && round.phase === 'combat') updateBots(now, dt);
    }

    // 对手只公开绘制所需信息，不传背包、输入或资金。反馈事件只消费一次。
    function view(index) {
      const p = players[index];
      const other = pvp && enemies(p)[0];
      const { x, y, aim, r, dead, hp, armor, armorLeft, muzzleFlash, lastHitAt, speed,
        reloading, reloadShell, nextPunchAt, shotIndex, weaponIndex, owned, stats, ready } = p;
      const state = {
        player: { x, y, aim, r, dead, hp, armor, armorLeft, muzzleFlash, lastHitAt, speed,
          reloading, reloadShell, nextPunchAt, shotIndex, weaponIndex, owned, ready,
          state: getState(p.input.keys), ammo: ammoFor(p), stats },
        match: { ...match, side: p.side, money: p.money },
        round: { ...round, action: p.action, result: p.result, resultInfo: p.resultInfo },
        targets, events: p.events.splice(0)
      };
      if (other) {
        const { x, y, aim, r, dead, hp, armor, armorLeft, muzzleFlash, revealUntil } = other;
        state.targets = [{ x, y, aim, r, dead, hp, armor, armorLeft, muzzleFlash, revealUntil }];
        state.round.botAction = other.action && { ...other.action, bot: { x, y } };
        state.round.enemyReady = other.ready;
      }
      return state;
    }

    startRound(now);
    return { command, step, view, players, match, get round() { return round; } };
  }

  return { createGame, WORLD, WALLS, SITES, MAX_HP, items, pistolIndex, clamp, deg2rad,
    distance, clearSegment, actionSite, shotLevel, spreadDegFor, itemStatus };
});
