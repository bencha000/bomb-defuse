(() => {
  'use strict';

  const CFG = window.GAME_CONFIG;
  if (!CFG) {
    document.body.textContent = 'config.js 未加载';
    return;
  }
  const SFX = window.SFX || {
    unlock() {}, play() {}, getState: () => ({ volume: 0, muted: true }),
    toggleMute() {}, changeVolume() {}, onChange() {}
  };

  // ---------------------------------------------------------------- canvas
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  let viewW = 0;
  let viewH = 0;
  let dpr = 1;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    viewW = window.innerWidth;
    viewH = window.innerHeight;
    canvas.width = Math.floor(viewW * dpr);
    canvas.height = Math.floor(viewH * dpr);
    canvas.style.width = viewW + 'px';
    canvas.style.height = viewH + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', resize);
  resize();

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
    muzzleFlash: 0,
    hurtFlash: 0
  };

  const player = { ...spawn };
  let weaponIndex = -1;
  const owned = new Set();
  let ammoState;
  const weapon = () => CFG.weapons[weaponIndex];
  const { melee } = CFG;
  const pistolIndex = CFG.weapons.findIndex(w => w.id === 'pistol');
  const freshAmmo = w => ({ ammo: w.mag, reserve: w.reserve, nextFireAt: 0 });

  // 枪械和空拳分别统计，近战不占用商店编号。
  let weaponStats;

  // ---------------------------------------------------------------- targets
  const targets = [];
  const MAX_HP = 100;
  const ai = CFG.ai;
  const difficulties = Object.keys(ai.difficulty);
  const difficulty = () => ai.difficulty[match.difficulty];
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  const tracers = [];
  const floats = [];
  const hurtDirs = [];
  let hitMarker = null;
  let explosionFlash = 0;
  let stepTimer = 0;
  let c4BeepTimer = 0;
  let defuseTickTimer = 0;
  let lastHitFeedbackAt = -Infinity;
  let menuSide = 'attack';
  let menuDifficulty = ai.defaultDifficulty;

  // ---------------------------------------------------------------- input
  const keys = new Set();
  const mouse = { x: viewW / 2, y: viewH / 2, held: false, clicked: false };

  function clearInput() {
    keys.clear();
    mouse.held = mouse.clicked = false;
    round.action = null;
  }

  window.addEventListener('keydown', (e) => {
    if (e.repeat || e.altKey || e.metaKey) return;
    const now = performance.now();
    // 全局音频控制：任何界面阶段都可用
    if (e.code === 'KeyM') {
      SFX.toggleMute();
      if (!SFX.getState().muted) SFX.play('uiClick');
      return;
    }
    if (e.code === 'BracketLeft' || e.code === 'Minus') {
      SFX.changeVolume(-0.1);
      SFX.play('uiClick');
      return;
    }
    if (e.code === 'BracketRight' || e.code === 'Equal') {
      SFX.changeVolume(0.1);
      SFX.play('uiClick');
      return;
    }
    if (round.phase === 'menu') {
      if (e.code === 'KeyF') {
        menuSide = menuSide === 'attack' ? 'defense' : 'attack';
        SFX.play('uiClick');
        refreshMenu();
      } else if (e.code === 'KeyG') {
        menuDifficulty = difficulties[(difficulties.indexOf(menuDifficulty) + 1) % difficulties.length];
        SFX.play('uiClick');
        refreshMenu();
      } else if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space') {
        e.preventDefault();
        startFromMenu();
      }
      return;
    }
    if (round.phase === 'finished' && (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space')) {
      e.preventDefault();
      return startMatch(now);
    }
    if (round.phase === 'buy' && now < round.deadline) {
      if (e.code === 'KeyF' && round.number === 1) {
        match.side = match.side === 'attack' ? 'defense' : 'attack';
        deployTeams();
        updateShop();
      }
      if (e.code === 'KeyG' && round.number === 1) {
        match.difficulty = difficulties[(difficulties.indexOf(match.difficulty) + 1) % difficulties.length];
        updateShop();
      }
      if (e.code === 'KeyB') {
        if (el.shop.hidden) {
          el.shop.hidden = false;
          updateShop();
        } else startCombat(now);
      }
      if (/^Digit[1-7]$/.test(e.code) && !el.shop.hidden) buyItem(Number(e.code.slice(5)) - 1);
      return;
    }
    if (round.phase !== 'combat' || player.dead) return;
    keys.add(e.code);
    if (['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight'].includes(e.code)) e.preventDefault();
    if (e.code === 'KeyR' && weapon() && !round.action) startReload(now);
    if (/^Digit[0-5]$/.test(e.code)) {
      const idx = Number(e.code.slice(5)) - 1;
      if ((idx === -1 || owned.has(idx)) && idx !== weaponIndex && !round.action) switchWeapon(idx);
    }
  });
  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
    if (e.code === 'KeyE') round.action = null;
  });
  window.addEventListener('blur', clearInput);

  window.addEventListener('mousemove', (e) => {
    mouse.x = e.clientX;
    mouse.y = e.clientY;
  });
  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || round.phase !== 'combat' || player.dead || round.action) return;
    mouse.held = true;
    mouse.clicked = true;
    e.preventDefault();
  });
  window.addEventListener('mouseup', (e) => {
    if (e.button === 0) mouse.held = false;
  });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---------------------------------------------------------------- state
  function getState() {
    // 原型用 C 代替 Ctrl：浏览器会拦截 Ctrl+W
    const crouch = keys.has('KeyC') || keys.has('ControlLeft') || keys.has('ControlRight');
    const shift = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const moving = keys.has('KeyW') || keys.has('KeyA') || keys.has('KeyS') || keys.has('KeyD');
    if (crouch) return 'crouch';
    if (!moving) return 'idle';
    if (shift) return 'walk';
    return 'sprint';
  }

  function switchWeapon(idx) {
    weaponIndex = idx;
    player.reloading = false;
    player.muzzleFlash = 0;
    player.shotIndex = 0;
    SFX.play('switchWeapon');
  }

  const gunFor = actor => actor === player ? weapon() : actor.gun;
  const ammoFor = actor => actor === player ? ammoState[weaponIndex] : actor.ammoState;

  function startReload(now, actor = player) {
    const w = gunFor(actor);
    const st = ammoFor(actor);
    if (actor.reloading || st.ammo >= w.mag || st.reserve <= 0) return;
    actor.reloading = true;
    if (actor === player) SFX.play('reloadStart', { weapon: w.id });
    // 散弹枪：逐发装填；其他武器：整体 reloadSec
    if (w.reloadPerShellSec && st.ammo < w.mag) {
      actor.reloadEnd = now + w.reloadPerShellSec * 1000;
      actor.reloadShell = st.ammo; // 当前装填进度（弹匣已有）
    } else {
      actor.reloadEnd = now + w.reloadSec * 1000;
      actor.reloadShell = -1;
    }
  }

  // ---------------------------------------------------------------- match
  const { economy, round: times } = CFG;
  let match;
  let round;

  function startMatch(now, opts = {}) {
    match = {
      attack: 0, defense: 0,
      side: opts.side ?? 'attack',
      difficulty: opts.difficulty ?? ai.defaultDifficulty,
      money: economy.startMoney, losses: 0
    };
    weaponStats = new Map([...CFG.weapons, melee].map(w =>
      [w, { kills: 0, damage: 0, hits: 0, shots: 0, lastTTK: null }]));
    el.menu.hidden = true;
    el.resultScreen.hidden = true;
    document.body.classList.remove('menu-open');
    startRound(now);
  }

  function startRound(now) {
    const number = match.attack + match.defense + 1;
    const overtime = match.attack === CFG.match.roundsToWin - 1 && match.defense === match.attack;
    round = {
      number, overtime, phase: 'buy', deadline: now + times.buyTimeSec * 1000,
      bomb: null, action: null, botAction: null, enemySite: SITES[(number - 1) % SITES.length]
    };
    clearInput();
    // 先按上回合的生死处理装备，再重置生命、弹药和动作。加时独立发装备。
    const carry = number > 1 && !overtime;
    if (!carry || player.dead) {
      owned.clear();
      owned.add(pistolIndex);
      player.armor = null;
      player.armorLeft = 0;
      weaponIndex = pistolIndex;
    } else if (!weapon()) {
      weaponIndex = [...owned].find(i => i !== pistolIndex) ?? pistolIndex;
    }
    Object.assign(player, spawn, { hp: MAX_HP, dead: false, lastHitAt: -Infinity });
    tracers.length = floats.length = hurtDirs.length = 0;
    hitMarker = null;
    explosionFlash = 0;
    stepTimer = 0;
    c4BeepTimer = 0;
    defuseTickTimer = 0;
    lastHitFeedbackAt = -Infinity;
    deployTeams(carry);
    ammoState = CFG.weapons.map(freshAmmo);
    if (overtime) {
      match.money = CFG.match.overtime.startMoney;
      if (CFG.match.overtime.loadout === 'long-gun') equipGun(CFG.weapons.findIndex(w => w.id === 'rifle'));
    }
    el.shop.hidden = true;
    el.banner.hidden = true;
    el.c4Alert.hidden = true;
    el.resultScreen.hidden = true;
    el.killfeed.replaceChildren();
    el.killfeed.hidden = true;
  }

  function startCombat(now) {
    if (round.phase !== 'buy') return;
    el.shop.hidden = true;
    clearInput();
    round.phase = 'combat';
    round.deadline = now + times.combatTimeSec * 1000;
    SFX.play('roundStart');
  }

  function credit(amount) {
    const before = match.money;
    match.money = Math.min(economy.maxMoney, before + amount);
    return match.money - before;
  }

  function settle(winner, reason, now) {
    if (round.phase !== 'combat') return;
    clearInput();
    player.reloading = false;
    player.vx = player.vy = player.speed = 0;
    round.botAction = null;
    round.phase = 'result';
    round.deadline = now + times.endTimeSec * 1000;
    match[winner]++;
    const won = winner === match.side;
    const before = match.money;
    if (won) {
      match.losses = 0;
      if (reason === 'defuse') credit(economy.defuseReward);
      // 配置没有独立的守时奖金，沿用常规歼灭胜利奖金。
      credit(reason === 'explode' ? economy.winBombExplode :
        reason === 'defuse' ? economy.winDefuse : economy.winElimination);
    } else {
      credit(Math.min(economy.lossCap, economy.lossBase + match.losses * economy.lossStreakStep));
      match.losses++;
    }
    const reasons = { explode: 'C4 爆炸', defuse: 'C4 已拆除', timeout: '超时未安放', elimination: '全歼敌人' };
    const detail = !won && reason === 'elimination' ? '你已阵亡' : reasons[reason];
    const reward = match.money - before;
    round.result = `${won ? '胜利' : '失败'} · ${detail} · +$${reward}`;
    round.matchOver = match[winner] >= CFG.match.roundsToWin;
    const outcomeLabels = {
      elimination: won ? '全歼敌方' : '我方被全歼',
      explode: 'C4 爆炸', defuse: 'C4 已拆除', timeout: '超时未安放'
    };
    round.resultInfo = {
      won, winner, reason,
      title: won ? '回合胜利' : '回合失败',
      detail: outcomeLabels[reason],
      winnerName: winner === 'attack' ? '进攻方' : '防守方',
      reward,
      matchOver: round.matchOver
    };
    // 回合结束提示音：爆炸 / 拆除先播放对应音效，再补结算旋律
    const endSound = round.matchOver ? (won ? 'matchWin' : 'matchLose') : (won ? 'roundWin' : 'roundLose');
    if (reason === 'explode') {
      SFX.play('explode');
      explosionFlash = 1;
      setTimeout(() => {
        if (round.phase === 'result' || round.phase === 'finished') SFX.play(endSound);
      }, 550);
    } else if (reason === 'defuse') {
      SFX.play('defuseDone');
      setTimeout(() => {
        if (round.phase === 'result' || round.phase === 'finished') SFX.play(endSound);
      }, 260);
    } else {
      SFX.play(endSound);
    }
  }

  const near = (point, radius) => Math.hypot(point.x - player.x, point.y - player.y) <= radius;
  function actionSite() {
    if (player.dead) return;
    if (match.side === 'attack' && !round.bomb) return SITES.find(s => near(s, s.r));
    if (match.side === 'defense' && round.bomb && near(round.bomb, CFG.map.defuseRadiusM)) {
      return round.bomb.site;
    }
  }

  function plant(site, position, now) {
    const byPlayer = match.side === 'attack';
    round.carrier = null;
    round.bomb = { x: position.x, y: position.y, site };
    round.deadline = now + times.c4TimerSec * 1000;
    round.action = null;
    c4BeepTimer = 0.35;
    defuseTickTimer = 0;
    if (match.side === 'attack') credit(economy.plantReward);
    SFX.play('planted', { byPlayer });
    addFeedSystem(`C4 已安放于 ${site.name} 点${byPlayer ? '' : ' · 敌方安放'}`);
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
    const site = actionSite();
    if (!keys.has('KeyE') || round.action?.site !== site) round.action = null;
    if (keys.has('KeyE') && site && !round.action) {
      const duration = (round.bomb ? times.defuseTimeSec : times.plantTimeSec) * 1000;
      round.action = { site, start: now, end: now + duration };
      player.reloading = false;
      mouse.held = mouse.clicked = false;
    }
    // 同一帧跨过两个截止点时，按实际先后判定，读条必须在倒计时结束前完成。
    const a = round.action;
    if (a && now >= a.end && a.end < round.deadline) {
      if (round.bomb) return settle('defense', 'defuse', now);
      plant(a.site, player, a.end);
    }
    if (now >= round.deadline) {
      if (round.bomb) settle('attack', 'explode', now);
      else settle('defense', 'timeout', now);
    }
  }

  // ---------------------------------------------------------------- shop
  const items = [...CFG.weapons, ...CFG.armor];
  const buttons = [];

  function equipGun(idx) {
    if (CFG.weapons[idx].id !== 'pistol') {
      for (const i of owned) if (CFG.weapons[i].id !== 'pistol') owned.delete(i);
    }
    owned.add(idx);
    switchWeapon(idx);
  }

  function itemStatus(i) {
    const item = items[i];
    const equipped = item.armorValue ? player.armor === item && player.armorLeft === item.armorValue : owned.has(i);
    const blocked = item.armorValue && player.armor?.armorValue > item.armorValue;
    if (equipped) return '已装备';
    if (blocked) return '已有更强护甲';
    if (item.price > match.money) return '余额不足';
    return '';
  }

  function buyItem(i) {
    if (round.phase !== 'buy' || performance.now() >= round.deadline || el.shop.hidden || itemStatus(i)) return;
    const item = items[i];
    match.money -= item.price;
    if (item.armorValue) {
      player.armor = item;
      player.armorLeft = item.armorValue;
      SFX.play('uiClick');
    } else equipGun(i);
    updateShop();
  }

  function setupShop() {
    items.forEach((item, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      const label = document.createElement('span');
      const detail = item.armorValue ? `${item.armorValue} 护甲 · 吸收 ${item.absorptionRatio * 100}%` :
        `${item.mag} 发 · 击杀 +$${item.killReward}`;
      label.textContent = `${i + 1}　${item.name}　${detail}`;
      button.append(label, document.createElement('span'));
      button.addEventListener('click', () => buyItem(i));
      document.getElementById(item.armorValue ? 'vests' : 'guns').append(button);
      buttons.push(button);
    });
    document.getElementById('ready').addEventListener('click', () => startCombat(performance.now()));
  }

  function updateShop() {
    el.balance.textContent = `$${match.money}`;
    buttons.forEach((button, i) => {
      const status = itemStatus(i);
      button.disabled = !!status;
      button.classList.toggle('equipped', status === '已装备');
      const item = items[i];
      const refill = player.armor === item && player.armorLeft < item.armorValue;
      button.lastElementChild.textContent = i === pistolIndex ? '免费配发' :
        `${status || (refill ? '补满' : '')} $${item.price}`;
    });
    el.purchaseInfo.textContent = `${sideName()} · ${difficulty().name}${round.number === 1 ? ' · F 阵营 / G 难度' : ''} · 存活保留枪械和剩余护甲`;
  }

  function sideName() {
    return match.side === 'attack' ? '进攻方' : '防守方';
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

  function updateMovement(dt) {
    const state = getState();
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

  // ---------------------------------------------------------------- camera
  const cam = { cx: WORLD.w / 2, cy: WORLD.h / 2, scale: 32 };

  function updateCamera() {
    cam.scale = clamp(viewW / 32, 24, 48);
    const halfW = viewW / (2 * cam.scale);
    const halfH = viewH / (2 * cam.scale);
    cam.cx = WORLD.w <= halfW * 2 ? WORLD.w / 2 : clamp(player.x, halfW, WORLD.w - halfW);
    cam.cy = WORLD.h <= halfH * 2 ? WORLD.h / 2 : clamp(player.y, halfH, WORLD.h - halfH);
  }

  const worldToScreen = (x, y) => ({
    x: (x - cam.cx) * cam.scale + viewW / 2,
    y: (y - cam.cy) * cam.scale + viewH / 2
  });

  const screenToWorld = (x, y) => ({
    x: (x - viewW / 2) / cam.scale + cam.cx,
    y: (y - viewH / 2) / cam.scale + cam.cy
  });

  // ---------------------------------------------------------------- shooting
  function shotLevel(state, actor = player) {
    const profile = CFG.accuracy.stateProfiles[state][gunFor(actor).class];
    return profile[Math.min(actor.shotIndex, profile.length - 1)];
  }

  function spreadDegFor(state, actor = player) {
    const w = gunFor(actor);
    if (!w) return 0;
    if (w.class === 'shotgun') {
      return CFG.accuracy.shotgun.spreadDeg * CFG.accuracy.shotgun.stateMultiplier[state];
    }
    return CFG.accuracy.levelToSpreadDeg[shotLevel(state, actor)];
  }

  function fireOnce(now, actor = player) {
    const w = gunFor(actor);
    const st = ammoFor(actor);
    if (actor.reloading || now < st.nextFireAt) return;
    if (st.ammo <= 0) return startReload(now, actor);

    const bot = actor !== player;
    const state = bot ? 'idle' : getState(); // AI 停步瞄准后才开火
    const rate = bot ? difficulty().fireRateRatio : 1;
    st.ammo -= 1;
    st.nextFireAt = now + 60000 / (w.rpm * rate);
    actor.lastShotAt = now;
    actor.recoveryAcc = 0;
    actor.muzzleFlash = 0.06;
    if (!bot) weaponStats.get(w).shots += 1;
    if (bot) SFX.play('enemyShot', { weapon: w.id, distance: distance(actor, player) });
    else SFX.play('gunshot', { weapon: w.id });

    const aim = actor.aim + (bot ? (Math.random() * 2 - 1) * deg2rad(difficulty().aimErrorDeg) : 0);
    const spread = deg2rad(spreadDegFor(state, actor));
    for (let i = 0; i < (w.pellets || 1) && round.phase === 'combat'; i++) {
      castAndHit(actor, aim + (Math.random() * 2 - 1) * spread, w.damagePerPellet ?? w.damage, now);
    }
    if (!w.pellets) actor.shotIndex = Math.min(actor.shotIndex + 1, 3);
    if (st.ammo === 0 && round.phase === 'combat') startReload(now, actor);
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

  function castAndHit(actor, angle, baseDamage, now) {
    const ox = actor.x;
    const oy = actor.y;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const maxDist = 60;

    let bestT = maxDist;
    let hitTarget = null;

    let hitRadius;
    for (const t of actor === player ? targets : [player]) {
      if (t.dead) continue;
      const radius = t.r * (t === player ? CFG.movement.modes[getState()].hitboxScale ?? 1 : 1);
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
    tracers.push({ x1: ox, y1: oy, x2: ex, y2: ey, life: 0.07, max: 0.07, enemy: actor !== player });
    if (!hitTarget) return;
    // 俯视视角下以射线穿过的小中心圆为头部，双方采用相同倍率和护甲吸收规则。
    const head = rayCircle(ox, oy, dx, dy, hitTarget.x, hitTarget.y, hitRadius * ai.headRadiusRatio) !== null;
    const damage = computeDamage(baseDamage, bestT, gunFor(actor).distanceFalloff);
    if (damage > 0.01) damageTarget(hitTarget, damage, head, ex, ey, now, actor);
  }

  function punch(now) {
    if (now < player.nextPunchAt) return;
    player.nextPunchAt = now + melee.cooldownMs;
    weaponStats.get(melee).shots++;
    let nearest = null;
    let reach = melee.rangeM;
    for (const t of targets) {
      if (t.dead) continue;
      const d = distance(player, t);
      if (d > reach) continue;
      const forward = (t.x - player.x) * Math.cos(player.aim) + (t.y - player.y) * Math.sin(player.aim);
      if (forward < d * Math.cos(deg2rad(melee.halfAngleDeg)) || !clearSegment(player, t, WALLS)) continue;
      nearest = t;
      reach = d;
    }
    SFX.play('punch', { hit: !!nearest });
    if (nearest) damageTarget(nearest, melee.damage, false, nearest.x, nearest.y, now, player);
  }

  function damageTarget(t, raw, head, x, y, now, from = null) {
    const attack = gunFor(from ?? player) ?? melee;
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
    const label = (head ? '爆头 ' : '') + (t === player ? '−' : '') + Math.round(damage);
    floats.push({ x, y, text: label, life: 0.7, max: 0.7, incoming: t === player });
    if (t === player) {
      const attacker = from && from !== player ? from : null;
      if (attacker) attacker.revealUntil = now + 1000;
      hurtDirs.push({
        angle: attacker ? Math.atan2(attacker.y - player.y, attacker.x - player.x) : 0,
        life: 1.0, max: 1.0
      });
      player.hurtFlash = Math.min(1, player.hurtFlash + (t.dead ? 0.9 : 0.55));
      SFX.play('hurt');
      if (t.dead) {
        clearInput();
        t.reloading = false;
        t.speed = t.vx = t.vy = 0;
        addFeed('death', attacker?.name || '敌人', attacker?.gun?.name || '枪械', '你', head);
        // 安放后进攻方阵亡，防守方仍须在爆炸前拆包。
        if (match.side === 'defense' || !round.bomb) {
          settle(match.side === 'attack' ? 'defense' : 'attack', 'elimination', now);
        }
      }
      return;
    }

    const s = weaponStats.get(attack);
    s.hits += 1;
    s.damage += damage;
    hitMarker = { life: 0.16, max: 0.16, head, kill: t.dead };
    if (t.dead) SFX.play('kill');
    else if (now - lastHitFeedbackAt > 35) SFX.play('hit', { head });
    lastHitFeedbackAt = now;

    if (t.dead) {
      t.state = 'dead';
      if (round.botAction?.bot === t) round.botAction = null;
      if (round.carrier === t) {
        round.carrier = null;
        round.dropped = { x: t.x, y: t.y };
      }
      const ttk = Math.round(now - t.firstHitAt);
      s.kills += 1;
      s.lastTTK = ttk;
      const reward = credit(attack.killReward);
      addFeed('kill', '你', attack.name, t.name || '敌人', head, `+$${reward}`);
      floats.push({ x: t.x, y: t.y - 0.8, text: `TTK ${ttk}ms · +$${reward}`, life: 1.2, max: 1.2, big: true });
      if (targets.every(target => target.dead) && !(round.bomb && match.side === 'defense')) {
        settle(match.side, 'elimination', now);
      }
    }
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

  function deployTeams(carry = false) {
    const attacking = match.side === 'defense'; // 从 AI 视角
    player.x = attacking ? 19.5 : spawn.x;
    player.y = attacking ? 4.5 : spawn.y;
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

    const retaking = match.side === 'attack' && round.bomb && bot === assigned;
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
    return round.bomb || match.side === 'defense' ? 'guard' : 'patrol';
  }

  function updateBots(now, dt) {
    const alive = targets.filter(t => !t.dead);
    const objective = round.dropped || (match.side === 'attack' && round.bomb);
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

  // ---------------------------------------------------------------- render
  function drawGrid() {
    const step = 5;
    ctx.strokeStyle = 'rgba(255,255,255,0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= WORLD.w; x += step) {
      const a = worldToScreen(x, 0);
      const b = worldToScreen(x, WORLD.h);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    for (let y = 0; y <= WORLD.h; y += step) {
      const a = worldToScreen(0, y);
      const b = worldToScreen(WORLD.w, y);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
  }

  function drawSites() {
    for (const s of SITES) {
      const p = worldToScreen(s.x, s.y);
      ctx.beginPath();
      ctx.arc(p.x, p.y, s.r * cam.scale, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(50, 240, 140, 0.055)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(50, 240, 140, 0.28)';
      ctx.setLineDash([6, 6]);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = 'rgba(50, 240, 140, 0.55)';
      ctx.font = '600 22px "Cascadia Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(s.name, p.x, p.y - s.r * cam.scale + 16);
    }
  }

  function drawWalls() {
    for (const w of WALLS) {
      const p = worldToScreen(w.x, w.y);
      ctx.fillStyle = '#252833';
      ctx.strokeStyle = '#3a3f52';
      ctx.lineWidth = 1;
      ctx.fillRect(p.x, p.y, w.w * cam.scale, w.h * cam.scale);
      ctx.strokeRect(p.x, p.y, w.w * cam.scale, w.h * cam.scale);
    }
  }

  function drawBomb() {
    if (round.phase !== 'combat') return;
    if (round.dropped) {
      const p = worldToScreen(round.dropped.x, round.dropped.y);
      ctx.fillStyle = '#ffc65c';
      ctx.font = 'bold 15px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('C4', p.x, p.y);
    }
    if (!round.bomb) return;
    const p = worldToScreen(round.bomb.x, round.bomb.y);
    const radius = CFG.map.defuseRadiusM * cam.scale;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffc65c';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#ffc65c';
    ctx.fillRect(p.x - 14, p.y - radius - 10, 28, 20);
    ctx.fillStyle = '#12131a';
    ctx.font = 'bold 14px monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText('C4', p.x, p.y - radius);
  }

  function drawTargets() {
    for (const t of targets) {
      if (t.dead) continue;
      const p = worldToScreen(t.x, t.y);
      const r = t.r * cam.scale;

      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(232, 70, 58, 0.85)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + Math.cos(t.aim) * r * 1.8, p.y + Math.sin(t.aim) * r * 1.8);
      ctx.strokeStyle = t.muzzleFlash > 0 ? '#ffe184' : '#661b19';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * ai.headRadiusRatio, 0, Math.PI * 2);
      ctx.fillStyle = '#ffb19c';
      ctx.fill();
      const barW = 34;
      const ratio = Math.max(0, t.hp / MAX_HP);
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(p.x - barW / 2, p.y - r - 12, barW, 4);
      ctx.fillStyle = ratio > 0.5 ? '#32f08c' : ratio > 0.25 ? '#efaa17' : '#e8463a';
      ctx.fillRect(p.x - barW / 2, p.y - r - 12, barW * ratio, 4);
      if (t.armorLeft > 0) {
        ctx.fillStyle = '#78c7ff';
        ctx.fillRect(p.x - barW / 2, p.y - r - 7, barW * t.armorLeft / t.armor.armorValue, 2);
      }
      if (t === round.carrier || t.state === 'aim') {
        ctx.fillStyle = '#ffc65c';
        ctx.font = 'bold 13px monospace';
        ctx.textAlign = 'center';
        ctx.fillText(t.state === 'aim' ? '!' : 'C4', p.x, p.y - r - 21);
      }
    }
  }

  function drawPlayer(now) {
    if (player.dead) return;
    const p = worldToScreen(player.x, player.y);
    const r = player.r * cam.scale;
    if (performance.now() - player.lastHitAt < 180) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 5, 0, Math.PI * 2);
      ctx.strokeStyle = '#ff8066';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    // 空拳用真实攻击范围替代散布锥，出拳时短暂高亮。
    const unarmed = !weapon();
    const spread = deg2rad(unarmed ? melee.halfAngleDeg : spreadDegFor(getState()));
    const len = (unarmed ? melee.rangeM : 9) * cam.scale;
    const swinging = unarmed && player.nextPunchAt - now > melee.cooldownMs - 130;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.arc(p.x, p.y, len, player.aim - spread, player.aim + spread);
    ctx.closePath();
    ctx.fillStyle = swinging ? 'rgba(255, 198, 92, 0.48)' : 'rgba(50, 240, 140, 0.07)';
    ctx.fill();
    if (unarmed) {
      ctx.lineWidth = swinging ? 3 : 1.5;
      ctx.strokeStyle = swinging ? '#ffc65c' : 'rgba(50, 240, 140, 0.55)';
      ctx.stroke();
    }

    // 本体
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = '#32f08c';
    ctx.fill();

    // 朝向
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x + Math.cos(player.aim) * r * 2.2, p.y + Math.sin(player.aim) * r * 2.2);
    ctx.strokeStyle = '#0a3a22';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // 枪口火光
    if (player.muzzleFlash > 0) {
      const mx = p.x + Math.cos(player.aim) * r * 2.4;
      const my = p.y + Math.sin(player.aim) * r * 2.4;
      ctx.beginPath();
      ctx.arc(mx, my, 5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 220, 140, 0.9)';
      ctx.fill();
    }
  }

  function drawTracers(dt) {
    for (let i = tracers.length - 1; i >= 0; i -= 1) {
      const tr = tracers[i];
      tr.life -= dt;
      if (tr.life <= 0) {
        tracers.splice(i, 1);
        continue;
      }
      const a = worldToScreen(tr.x1, tr.y1);
      const b = worldToScreen(tr.x2, tr.y2);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = tr.enemy ? '#ff8066' : `rgba(255, 240, 200, ${0.55 * (tr.life / tr.max)})`;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  function drawFloats(dt) {
    for (let i = floats.length - 1; i >= 0; i -= 1) {
      const f = floats[i];
      f.life -= dt;
      if (f.life <= 0) {
        floats.splice(i, 1);
        continue;
      }
      const k = 1 - f.life / f.max;
      const p = worldToScreen(f.x, f.y - k * 0.9);
      const alpha = 1 - k;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = f.incoming ? '#ff8066' : f.big ? '#32f08c' : '#ffffff';
      ctx.font = f.big ? '600 13px "Cascadia Mono", monospace' : '600 12px "Cascadia Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(f.text, p.x, p.y);
      ctx.globalAlpha = 1;
    }
  }

  function drawCrosshair() {
    const state = getState();
    const spread = deg2rad(spreadDegFor(state));
    const radius = Math.tan(spread) * 9 * cam.scale;

    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(mouse.x, mouse.y, Math.max(2, radius), 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(mouse.x - 8, mouse.y);
    ctx.lineTo(mouse.x - 3, mouse.y);
    ctx.moveTo(mouse.x + 3, mouse.y);
    ctx.lineTo(mouse.x + 8, mouse.y);
    ctx.moveTo(mouse.x, mouse.y - 8);
    ctx.lineTo(mouse.x, mouse.y - 3);
    ctx.moveTo(mouse.x, mouse.y + 3);
    ctx.lineTo(mouse.x, mouse.y + 8);
    ctx.stroke();
  }

  // 受击屏幕边缘红闪 + 受击方向弧线 + 爆炸闪屏
  function drawHurtOverlay() {
    if (explosionFlash > 0.01) {
      ctx.fillStyle = `rgba(255, 170, 80, ${0.45 * explosionFlash})`;
      ctx.fillRect(0, 0, viewW, viewH);
    }
    if (player.hurtFlash > 0.01) {
      const flash = player.hurtFlash;
      const inner = Math.min(viewW, viewH) * 0.32;
      const outer = Math.hypot(viewW, viewH) * 0.62;
      const g = ctx.createRadialGradient(viewW / 2, viewH / 2, inner, viewW / 2, viewH / 2, outer);
      g.addColorStop(0, 'rgba(232, 50, 40, 0)');
      g.addColorStop(0.55, `rgba(232, 50, 40, ${0.22 * flash})`);
      g.addColorStop(1, `rgba(232, 30, 25, ${0.62 * flash})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, viewW, viewH);
    }
    if (!hurtDirs.length) return;
    const p = worldToScreen(player.x, player.y);
    for (const hd of hurtDirs) {
      const k = hd.life / hd.max;
      const radius = 54 + (1 - k) * 22;
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, hd.angle - 0.4, hd.angle + 0.4);
      ctx.strokeStyle = `rgba(255, 90, 74, ${0.85 * k})`;
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.lineCap = 'butt';
      const ax = p.x + Math.cos(hd.angle) * (radius + 13);
      const ay = p.y + Math.sin(hd.angle) * (radius + 13);
      ctx.beginPath();
      ctx.arc(ax, ay, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 90, 74, ${0.9 * k})`;
      ctx.fill();
    }
  }

  // 命中标记：白色普通 / 金色爆头 / 红色击杀
  function drawHitMarker() {
    if (!hitMarker) return;
    const k = hitMarker.life / hitMarker.max;
    const x = mouse.x;
    const y = mouse.y;
    const color = hitMarker.kill ? '#ff5a4a' : hitMarker.head ? '#ffc65c' : '#ffffff';
    const inner = 6;
    const outer = 12 + (1 - k) * 4;
    ctx.strokeStyle = color;
    ctx.globalAlpha = Math.min(1, k * 1.6);
    ctx.lineWidth = hitMarker.kill ? 2.6 : 1.8;
    ctx.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      ctx.moveTo(x + sx * inner, y + sy * inner);
      ctx.lineTo(x + sx * outer, y + sy * outer);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // 小地图：仅当敌人与玩家之间有视线（12m 内无遮挡）或刚被其命中时显示，不做全图透视
  const MINIMAP_VISION_M = 12;
  function enemyOnMinimap(t, now) {
    if (t.dead) return false;
    if (now < (t.revealUntil || 0)) return true;
    if (player.dead) return false;
    return distance(player, t) <= MINIMAP_VISION_M && clearSegment(player, t, WALLS);
  }

  function drawMinimap(now) {
    const mw = clamp(viewW * 0.17, 150, 198);
    const scale = mw / WORLD.w;
    const mh = WORLD.h * scale;
    const x = viewW - mw - 14;
    const y = viewH - mh - 14;
    const toX = (wx) => x + wx * scale;
    const toY = (wy) => y + wy * scale;

    ctx.save();
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, mw, mh, 8);
    else ctx.rect(x, y, mw, mh);
    ctx.fillStyle = 'rgba(12, 14, 21, 0.86)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.rect(x, y, mw, mh);
    ctx.clip();

    // 墙体与掩体轮廓
    for (let i = 0; i < WALLS.length; i += 1) {
      const w = WALLS[i];
      ctx.fillStyle = i < 4 ? '#2b3040' : 'rgba(255, 255, 255, 0.24)';
      ctx.fillRect(toX(w.x), toY(w.y), w.w * scale, w.h * scale);
    }
    // 包点 A / B
    for (const s of SITES) {
      const sx = toX(s.x);
      const sy = toY(s.y);
      const sr = s.r * scale;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(50, 240, 140, 0.1)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(50, 240, 140, 0.5)';
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(50, 240, 140, 0.9)';
      ctx.font = '700 11px "Cascadia Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(s.name, sx, sy);
    }
    if (round.phase === 'combat') {
      // 掉落的 C4
      if (round.dropped) {
        ctx.beginPath();
        ctx.arc(toX(round.dropped.x), toY(round.dropped.y), 3.2, 0, Math.PI * 2);
        ctx.fillStyle = '#ffc65c';
        ctx.fill();
      }
      // 已安放的 C4（闪烁）
      if (round.bomb) {
        const bx = toX(round.bomb.x);
        const by = toY(round.bomb.y);
        const pulse = 0.55 + 0.45 * Math.sin(now / 140);
        ctx.beginPath();
        ctx.arc(bx, by, 5 + pulse * 3, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 140, 60, ${0.18 + pulse * 0.18})`;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(bx, by, 3.4, 0, Math.PI * 2);
        ctx.fillStyle = '#ff8a3c';
        ctx.fill();
        ctx.strokeStyle = '#ffd9b0';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      // 敌人：按视线规则显示
      for (const t of targets) {
        if (!enemyOnMinimap(t, now)) continue;
        const ex = toX(t.x);
        const ey = toY(t.y);
        ctx.beginPath();
        ctx.arc(ex, ey, 3.3, 0, Math.PI * 2);
        ctx.fillStyle = '#e8463a';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    // 玩家位置与朝向
    const px = toX(player.x);
    const py = toY(player.y);
    const facing = player.aim;
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(facing);
    ctx.beginPath();
    ctx.moveTo(8, 0);
    ctx.lineTo(-5, -4.5);
    ctx.lineTo(-2.5, 0);
    ctx.lineTo(-5, 4.5);
    ctx.closePath();
    ctx.fillStyle = player.dead ? 'rgba(50, 240, 140, 0.35)' : '#32f08c';
    ctx.fill();
    ctx.strokeStyle = 'rgba(8, 44, 28, 0.9)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + Math.cos(facing) * 13, py + Math.sin(facing) * 13);
    ctx.strokeStyle = 'rgba(50, 240, 140, 0.55)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    // 外边框
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, mw, mh, 8);
    else ctx.rect(x, y, mw, mh);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // ---------------------------------------------------------------- hud
  const el = {
    shop: document.getElementById('shop'),
    balance: document.getElementById('balance'),
    buyClock: document.getElementById('buy-clock'),
    purchaseInfo: document.getElementById('purchase-info'),
    attack: document.getElementById('attack'),
    defense: document.getElementById('defense'),
    clock: document.getElementById('clock'),
    phase: document.getElementById('phase'),
    side: document.getElementById('side'),
    money: document.getElementById('money'),
    armor: document.getElementById('armor'),
    hp: document.getElementById('hp'),
    enemies: document.getElementById('enemies'),
    bomb: document.getElementById('bomb'),
    hint: document.getElementById('hint'),
    progress: document.getElementById('progress'),
    weapon: document.getElementById('hud-weapon'),
    state: document.getElementById('hud-state'),
    speed: document.getElementById('hud-speed'),
    level: document.getElementById('hud-level'),
    spread: document.getElementById('hud-spread'),
    ammo: document.getElementById('hud-ammo'),
    rpm: document.getElementById('hud-rpm'),
    fps: document.getElementById('hud-fps'),
    ttk: document.getElementById('ttk-value'),
    audio: document.getElementById('hud-audio'),
    killfeed: document.getElementById('killfeed'),
    c4Alert: document.getElementById('c4-alert'),
    c4AlertText: document.getElementById('c4-alert-text'),
    banner: document.getElementById('banner'),
    bannerTitle: document.getElementById('banner-title'),
    bannerReason: document.getElementById('banner-reason'),
    bannerReward: document.getElementById('banner-reward'),
    menu: document.getElementById('menu'),
    menuSide: document.getElementById('menu-side'),
    menuDiff: document.getElementById('menu-diff'),
    menuAudio: document.getElementById('menu-audio-state'),
    resultScreen: document.getElementById('result-screen'),
    rsTitle: document.getElementById('rs-title'),
    rsSubtitle: document.getElementById('rs-subtitle'),
    rsScore: document.getElementById('rs-score'),
    rsKills: document.getElementById('rs-kills'),
    rsAcc: document.getElementById('rs-acc'),
    rsRounds: document.getElementById('rs-rounds'),
    restartBtn: document.getElementById('restart-btn')
  };

  // ---------------------------------------------------------------- feedback ui
  function appendFeed(row) {
    el.killfeed.append(row);
    el.killfeed.hidden = false;
    setTimeout(() => {
      row.remove();
      if (!el.killfeed.children.length) el.killfeed.hidden = true;
    }, 4700);
  }

  function addFeed(kind, killer, weaponName, victim, headshot, extra = '') {
    const row = document.createElement('div');
    row.className = `kf ${kind}`;
    const k = document.createElement('span');
    k.className = 'kf-k';
    k.textContent = killer;
    const w = document.createElement('span');
    w.className = 'kf-w';
    w.textContent = `[${weaponName}]`;
    const v = document.createElement('span');
    v.className = 'kf-v';
    v.textContent = victim;
    row.append(k, w, v);
    if (headshot) {
      const tag = document.createElement('span');
      tag.className = 'kf-tag head';
      tag.textContent = '爆头';
      row.append(tag);
    }
    if (extra) {
      const tag = document.createElement('span');
      tag.className = 'kf-tag reward';
      tag.textContent = extra;
      row.append(tag);
    }
    appendFeed(row);
  }

  function addFeedSystem(text) {
    const row = document.createElement('div');
    row.className = 'kf system';
    const span = document.createElement('span');
    span.textContent = text;
    row.append(span);
    appendFeed(row);
  }

  function refreshAudioUi() {
    const state = SFX.getState();
    const label = state.muted ? '静音' : `${Math.round(state.volume * 100)}%`;
    if (el.audio) el.audio.textContent = label;
    if (el.menuAudio) el.menuAudio.textContent = label;
  }

  function refreshMenu() {
    el.menuSide.textContent = menuSide === 'attack' ? '进攻方' : '防守方';
    el.menuDiff.textContent = ai.difficulty[menuDifficulty].name;
    refreshAudioUi();
  }

  function showMenu() {
    startMatch(performance.now(), { side: menuSide, difficulty: menuDifficulty });
    round.phase = 'menu';
    round.deadline = Infinity;
    el.menu.hidden = false;
    document.body.classList.add('menu-open');
    refreshMenu();
  }

  function startFromMenu() {
    if (round.phase !== 'menu') return;
    SFX.unlock();
    SFX.play('uiClick');
    startMatch(performance.now(), { side: menuSide, difficulty: menuDifficulty });
  }

  function showResultScreen() {
    if (!el.resultScreen.hidden) return;
    const playerWon = match[match.side] >= CFG.match.roundsToWin;
    let totalKills = 0;
    let totalHits = 0;
    let totalShots = 0;
    weaponStats.forEach((s, w) => {
      totalKills += s.kills;
      totalHits += s.hits;
      totalShots += s.shots * (w.pellets || 1);
    });
    const acc = totalShots ? `${Math.round(totalHits / totalShots * 100)}%` : '—';
    el.rsTitle.textContent = playerWon ? '胜利' : '失败';
    el.rsTitle.className = playerWon ? 'win' : 'lose';
    el.rsSubtitle.textContent = `你以${sideName()}身份作战 · ${difficulty().name}难度 · 先到 ${CFG.match.roundsToWin} 分获胜`;
    el.rsScore.innerHTML = `<span class="atk">进攻 ${match.attack}</span> : <span class="def">${match.defense} 防守</span>`;
    el.rsKills.textContent = String(totalKills);
    el.rsAcc.textContent = acc;
    el.rsRounds.textContent = String(match.attack + match.defense);
    el.resultScreen.hidden = false;
  }

  function setupUi() {
    el.restartBtn.addEventListener('click', () => {
      SFX.play('uiClick');
      startMatch(performance.now());
    });
    el.menu.addEventListener('click', () => startFromMenu());
    if (typeof SFX.onChange === 'function') SFX.onChange(refreshAudioUi);
  }

  function direction(point) {
    const dx = point.x - player.x;
    const dy = point.y - player.y;
    const arrow = '→↘↓↙←↖↑↗'[(Math.round(Math.atan2(dy, dx) * 4 / Math.PI) + 8) % 8];
    return `${arrow} ${Math.round(Math.hypot(dx, dy))}m`;
  }

  function updateMatchHud(now) {
    if (round.phase === 'menu') return;
    const seconds = Math.max(0, Math.ceil((round.deadline - now) / 1000));
    const clock = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    const finished = round.phase === 'finished';
    const phases = { buy: '购买', combat: round.bomb ? 'C4 已安放' : '战斗', result: '回合结算', finished: '比赛结束' };
    // 回合结果横幅
    if (round.phase === 'result' && round.resultInfo) {
      const info = round.resultInfo;
      el.banner.hidden = false;
      el.banner.classList.toggle('win', info.won);
      el.banner.classList.toggle('lose', !info.won);
      el.bannerTitle.textContent = info.matchOver ? `${info.title} · 比赛结束` : info.title;
      el.bannerReason.textContent = `${info.detail} · ${info.winnerName}获胜`;
      el.bannerReward.textContent = `本回合资金 +$${info.reward}`;
    } else {
      el.banner.hidden = true;
    }
    // C4 已安放醒目提示
    if (round.phase === 'combat' && round.bomb) {
      const remain = Math.max(0, round.deadline - now);
      el.c4Alert.hidden = false;
      el.c4Alert.classList.toggle('urgent', remain <= 10000);
      el.c4AlertText.textContent = `C4 已安放 · ${round.bomb.site.name} 点 · ${(remain / 1000).toFixed(1)} 秒`;
    } else {
      el.c4Alert.hidden = true;
    }
    el.attack.textContent = `进攻 ${match.attack}`;
    el.defense.textContent = `${match.defense} 防守`;
    el.clock.textContent = finished ? '终场' : clock;
    el.buyClock.textContent = clock;
    el.phase.textContent = `${CFG.match.format} · ${round.overtime ? '加时' : '第 ' + round.number + ' 回合'} · ${phases[round.phase]}`;
    el.side.textContent = `${sideName()} · ${difficulty().name}`;
    el.hp.textContent = Math.ceil(player.hp);
    el.hp.style.color = player.hp > 35 ? '#32f08c' : '#ff8066';
    el.enemies.textContent = `敌人 ${targets.filter(t => !t.dead).length}/${targets.length}`;
    el.money.textContent = `$${match.money}`;
    el.armor.textContent = player.armor ? `${player.armor.name} ${Math.ceil(player.armorLeft)}` : '无';
    el.progress.hidden = !round.action;
    if (finished || round.phase === 'result') {
      if (finished) showResultScreen();
      el.bomb.textContent = round.result;
      el.hint.textContent = finished ? '点击「重新开始」或按 Enter' : round.matchOver ? '比赛结束' : '即将进入下一回合';
      return;
    }
    if (round.phase === 'buy') {
      el.bomb.textContent = `${sideName()} · ${weapon()?.name || '空手'}${round.number === 1 ? ' · F 阵营 / G 难度' : ''}`;
      el.hint.textContent = round.number === 1 && !player.armor
        ? '手枪已配发 · B 打开商店 · 6 买半甲 · B 开战' : '按 B 购买装备 · 再按 B 开战';
      return;
    }
    const site = actionSite();
    const attack = match.side === 'attack';
    const verb = attack ? '安放' : '拆除';
    if (round.bomb) {
      el.bomb.textContent = `${round.bomb.site.name} 点 · C4 已安放 · ${clock}`;
      el.hint.textContent = attack ? '守住包点或全歼敌人' : `前往 C4　${direction(round.bomb)}`;
    } else if (attack) {
      el.bomb.textContent = '携带 C4 · 前往任一包点或全歼敌人';
      el.hint.textContent = SITES.map(s => `${s.name} ${direction(s)}`).join('　');
    } else {
      el.bomb.textContent = round.dropped ? 'C4 已掉落 · 阻止敌人拾取' : '守住 A、B 点或全歼敌人';
      el.hint.textContent = round.dropped ? `C4 ${direction(round.dropped)}` : SITES.map(s => `${s.name} ${direction(s)}`).join('　');
    }
    if (player.dead) el.hint.textContent = '你已阵亡 · 等待拆除或爆炸';
    if (round.botAction) {
      const job = round.botAction;
      const verb = round.bomb ? '拆除' : '安放';
      el.bomb.textContent = `敌人正在 ${job.site.name} 点${verb} C4 · ${((job.end - now) / 1000).toFixed(1)} 秒`;
      if (!player.dead) el.hint.textContent = `阻止敌人　${direction(job.bot)}`;
    }
    if (site) el.hint.textContent = `按住 E ${verb} C4 · ${attack ? times.plantTimeSec : times.defuseTimeSec} 秒`;
    if (round.action) {
      const a = round.action;
      el.progress.value = (now - a.start) / (a.end - a.start);
      el.hint.textContent = `${verb}中 · 还需 ${((a.end - now) / 1000).toFixed(1)} 秒`;
    }
  }

  function updateHud(fps, now) {
    updateMatchHud(now);
    const w = weapon();
    const st = ammoState[weaponIndex];
    const stats = weaponStats.get(w || melee);
    const state = getState();
    el.state.textContent = state.toUpperCase();
    el.speed.textContent = `${player.speed.toFixed(2)} m/s`;
    el.fps.textContent = String(Math.round(fps));
    const fired = stats.shots * (w?.pellets || 1);
    const accuracy = fired ? (stats.hits / fired * 100).toFixed(0) + '%' : '—';
    el.ttk.textContent =
      `击杀 ${stats.kills} · 伤害 ${Math.round(stats.damage)} · 命中 ${accuracy}` +
      (stats.lastTTK !== null ? `\nTTK ${stats.lastTTK}ms` : '\nTTK --');
    if (!w) {
      el.weapon.textContent = `${melee.name} · 左键出拳 · ${melee.rangeM} m`;
      el.level.textContent = el.ammo.textContent = '—';
      el.spread.textContent = `±${melee.halfAngleDeg}°`;
      el.rpm.textContent = now < player.nextPunchAt ? `冷却 ${((player.nextPunchAt - now) / 1000).toFixed(2)} s` : '可出拳';
      return;
    }
    const level = w.class === 'shotgun' ? '固定锥' : String(shotLevel(state));
    const spread = spreadDegFor(state).toFixed(2);

    el.weapon.textContent = `${w.name}  ·  ${weaponIndex + 1}/${CFG.weapons.length}`;
    el.level.textContent = player.reloading ? '换弹中' : level;
    el.spread.textContent = `±${spread}°`;
    el.ammo.textContent = player.reloading
      ? (w.reloadPerShellSec && player.reloadShell >= 0
          ? `装填 ${player.reloadShell}/${w.mag}`
          : 'RELOAD')
      : `${st.ammo} / ${st.reserve}`;
    el.rpm.textContent = `${w.rpm} RPM`;
  }

  // ---------------------------------------------------------------- loop
  let last = performance.now();
  let fps = 60;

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
        if (actor === player) SFX.play('shell');
        if (actor.reloadShell >= w.mag || st.reserve <= 0) {
          actor.reloading = false;
          if (actor === player) SFX.play('reloadEnd');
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
        if (actor === player) SFX.play('reloadEnd');
      }
    }
  }

  function updateWeapon(now, dt) {
    if (!weapon()) {
      if (mouse.clicked || mouse.held) punch(now);
      mouse.clicked = false;
      return;
    }
    updateGun(player, now, dt);
    // 开火
    const w = weapon();
    if (mouse.clicked) {
      mouse.clicked = false;
      if (w.class !== 'auto') fireOnce(now);
    }
    if (mouse.held && w.class === 'auto') fireOnce(now);
  }

  function updateFeedback(now, dt) {
    if (player.hurtFlash > 0) player.hurtFlash = Math.max(0, player.hurtFlash - dt * 2.4);
    if (explosionFlash > 0) explosionFlash = Math.max(0, explosionFlash - dt * 1.6);
    for (let i = hurtDirs.length - 1; i >= 0; i -= 1) {
      hurtDirs[i].life -= dt;
      if (hurtDirs[i].life <= 0) hurtDirs.splice(i, 1);
    }
    if (hitMarker) {
      hitMarker.life -= dt;
      if (hitMarker.life <= 0) hitMarker = null;
    }
    if (round.phase !== 'combat') {
      stepTimer = 0;
      return;
    }
    // 脚步声：仅奔跑（默认移动）时发声，静步与蹲行无声
    if (player.dead) {
      stepTimer = 0;
    } else {
      const sprinting = getState() === 'sprint' && player.speed > 2.2;
      if (sprinting) {
        stepTimer -= dt;
        if (stepTimer <= 0) {
          SFX.play('footstep');
          stepTimer = 0.3 + Math.random() * 0.06;
        }
      } else {
        stepTimer = 0;
      }
    }
    // C4 倒计时嘀嗒：越接近爆炸越急促
    if (round.bomb) {
      const remain = Math.max(0, (round.deadline - now) / 1000);
      const interval = remain <= 5 ? 0.18 : remain <= 10 ? 0.35 : remain <= 20 ? 0.6 : 1.0;
      c4BeepTimer -= dt;
      if (c4BeepTimer <= 0) {
        SFX.play('c4Beep', { urgent: remain <= 10 });
        c4BeepTimer = interval;
      }
      // 拆除读条时的额外嘀嗒声（玩家或 AI 拆包）
      const defusing = (round.action && round.bomb) || (round.botAction && round.bomb);
      if (defusing) {
        defuseTickTimer -= dt;
        if (defuseTickTimer <= 0) {
          SFX.play('defuseTick');
          defuseTickTimer = 0.5;
        }
      } else {
        defuseTickTimer = 0;
      }
    }
  }

  function frame(now) {
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    fps += (1 / Math.max(dt, 1e-4) - fps) * 0.08;
    if (round.phase === 'combat' && !player.dead) updateMovement(dt);
    updateRound(now);
    updateCamera();
    const mw = screenToWorld(mouse.x, mouse.y);
    player.aim = Math.atan2(mw.y - player.y, mw.x - player.x);
    if (round.phase === 'combat' && !player.dead && !round.action) updateWeapon(now, dt);
    if (round.phase === 'combat') updateBots(now, dt);
    if (player.muzzleFlash > 0) player.muzzleFlash -= dt;
    updateFeedback(now, dt);

    // 绘制
    ctx.fillStyle = '#12131a';
    ctx.fillRect(0, 0, viewW, viewH);

    drawGrid();
    drawSites();
    drawWalls();
    drawTargets();
    drawTracers(dt);
    drawPlayer(now);
    drawBomb();
    drawFloats(dt);
    drawHurtOverlay();
    drawHitMarker();
    if (round.phase !== 'menu') drawMinimap(now);
    if (el.shop.hidden && !player.dead && round.phase !== 'menu') drawCrosshair();

    updateHud(fps, now);
    requestAnimationFrame(frame);
  }

  setupUi();
  setupShop();
  showMenu();
  refreshAudioUi();
  requestAnimationFrame(frame);
})();
