(() => {
  'use strict';

  const CFG = window.GAME_CONFIG;
  if (!CFG) {
    document.body.textContent = 'config.js 未加载';
    return;
  }
  const SFX = window.SFX || {
    unlock() {}, play() {}, getState: () => ({ volume: 0, muted: true }),
    toggleMute() {}, setMuted() {}, setVolume() {}, changeVolume() {}, onChange() {}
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

  const { createGame, WORLD, WALLS, SITES, MAX_HP, items, pistolIndex, clamp,
    deg2rad, distance, clearSegment, actionSite, spreadDegFor, itemStatus } = window.BombCore;
  const { ai, melee, round: times } = CFG;
  const difficulties = Object.keys(ai.difficulty);
  const difficulty = () => ai.difficulty[match.difficulty];
  let local, player, targets, match, round;
  let offset = 0;
  let nextInput = 0;
  let hurtFlash = 0;
  const weapon = () => CFG.weapons[player.weaponIndex];
  const getState = () => player.state;
  const buttons = [];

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
  let pausedAt = 0;
  let lockActive = false;
  let lockRequested = false;
  let lockPending = false;
  let rawMotion = true;
  const aiming = () => !el.pause.open && el.shop.hidden && !player.dead &&
    (round.phase === 'buy' || round.phase === 'combat');

  function moveCursor(x, y) {
    mouse.x = clamp(x, 0, viewW);
    mouse.y = clamp(y, 0, viewH);
  }
  window.addEventListener('resize', () => moveCursor(mouse.x, mouse.y));

  async function requestLock() {
    if (!aiming() || !el.lockEnabled.checked || lockPending || !canvas.requestPointerLock || document.pointerLockElement) return;
    lockRequested = true;
    lockPending = true;
    try {
      // 优先读取设备原始位移，避免系统加速或指针回中对瞄准的影响。
      // 旧 WebView 返回 void，由 pointerlockchange / pointerlockerror 结束请求。
      if (rawMotion) await canvas.requestPointerLock({ unadjustedMovement: true });
      else await canvas.requestPointerLock();
    } catch (error) {
      lockPending = false;
      if (rawMotion && error?.name === 'NotSupportedError') {
        rawMotion = false;
        requestLock();
      }
    }
  }

  function releaseLock() {
    lockActive = false;
    if (document.pointerLockElement === canvas) document.exitPointerLock();
  }

  document.addEventListener('pointerlockerror', () => { lockPending = false; });
  document.addEventListener('pointerlockchange', () => {
    lockPending = false;
    if (document.pointerLockElement === canvas) {
      if (!aiming() || !el.lockEnabled.checked) return releaseLock();
      lockActive = true;
    } else if (lockActive) {
      // 浏览器可能吞掉 Esc 的 keydown。只在非主动解锁时打开菜单。
      lockActive = false;
      if (aiming()) openPause();
    }
  });

  function clearInput() {
    keys.clear();
    mouse.held = mouse.clicked = false;
  }

  function openPause() {
    if (el.pause.open || round.phase === 'menu' || round.phase === 'finished') return;
    pausedAt = performance.now();
    clearInput();
    if (!local && round.phase === 'combat') sendInput();
    el.shop.hidden = true;
    releaseLock();
    el.pauseTitle.textContent = local ? '游戏暂停' : '对局菜单';
    el.pauseNote.hidden = !!local;
    el.leave.hidden = !window.pywebview?.api?.quit_game;
    el.quit.textContent = el.leave.hidden ? '退出游戏 · 返回主菜单' : '退出游戏';
    el.pause.showModal();
  }

  function resume() {
    if (!el.pause.open) return;
    if (local) {
      // 整条单机时间轴扣除暂停时长，换弹、读条、AI 和回合共用同一个时钟。
      last = performance.now();
      offset -= last - pausedAt;
    }
    el.pause.close();
    requestLock();
  }

  function command(msg) {
    if (!local) return lobby.send(msg);
    local.command(0, msg, performance.now() + offset);
    applyState(local.view(0));
    if (!el.shop.hidden) updateShop();
  }

  function restart() {
    if (local) startMatch(performance.now());
    else lobby.send({ type: 'rematch' });
  }

  function toggleShop() {
    el.shop.hidden = !el.shop.hidden;
    if (el.shop.hidden) return requestLock();
    releaseLock();
    updateShop();
  }

  function buyItem(index) {
    if (!el.shop.hidden) command({ type: 'buy', index });
  }

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && e.repeat) e.preventDefault();
    if (e.repeat || e.altKey || e.metaKey) return;
    if (lobby.visible) {
      if (e.code === 'Escape') lobby.disconnect();
      return;
    }
    if (e.code === 'Escape') {
      e.preventDefault();
      if (round.phase === 'finished') return lobby.disconnect();
      return el.pause.open ? resume() : openPause();
    }
    if (e.target instanceof HTMLButtonElement && ['Enter', 'Space'].includes(e.code)) return;
    const now = performance.now() + offset;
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
    if (el.pause.open) return;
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
      return restart();
    }
    if (round.phase === 'buy' && now < round.deadline) {
      if (local && round.number === 1) {
        if (e.code === 'KeyF') command({ type: 'side' });
        if (e.code === 'KeyG') command({ type: 'difficulty',
          value: difficulties[(difficulties.indexOf(match.difficulty) + 1) % difficulties.length] });
      }
      if (e.code === 'KeyB') toggleShop();
      if (!el.shop.hidden) {
        if (/^Digit[1-7]$/.test(e.code)) buyItem(Number(e.code.slice(5)) - 1);
        return;
      }
    }
    if (/^Digit[0-5]$/.test(e.code) && (round.phase === 'buy' || round.phase === 'combat')) {
      return command({ type: 'switch', index: Number(e.code.slice(5)) - 1 });
    }
    if (round.phase !== 'combat' || player.dead) return;
    keys.add(e.code);
    if (['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight'].includes(e.code)) e.preventDefault();
    if (e.code === 'KeyR') command({ type: 'reload' });
  });
  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
    if (!el.pause.open && e.code === 'KeyE' && round.action) sendInput();
  });
  window.addEventListener('blur', () => {
    clearInput();
    if (!el.pause.open && round.phase === 'combat') sendInput();
  });

  window.addEventListener('mousemove', (e) => {
    if (!aiming() || lockPending) return;
    // 解锁事件与 pointerLockElement 的变化可能分属不同任务，期间不能写入 (0, 0)。
    if (lockActive !== (document.pointerLockElement === canvas)) return;
    if (!lockActive) return moveCursor(e.clientX, e.clientY);
    const { movementX: dx, movementY: dy } = e;
    // 单个回中事件可带来半屏甚至整屏的假位移。整对丢弃，避免夹到左上角。
    const limit = Math.max(128, Math.min(viewW, viewH) * 0.3);
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.max(Math.abs(dx), Math.abs(dy)) > limit) return;
    moveCursor(mouse.x + dx, mouse.y + dy);
  });
  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !aiming()) return;
    if (!lockActive && !lockPending && document.pointerLockElement !== canvas) {
      moveCursor(e.clientX, e.clientY);
      requestLock();
    }
    if (round.phase !== 'combat' || round.action) return;
    mouse.held = true;
    mouse.clicked = true;
    e.preventDefault();
  });
  window.addEventListener('mouseup', (e) => {
    if (e.button === 0) mouse.held = false;
  });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  function startMatch(now, opts = {}) {
    el.pause.close();
    releaseLock();
    lockRequested = false;
    local = createGame({ now, ...opts });
    offset = 0;
    round = null;
    el.menu.hidden = true;
    document.body.classList.remove('menu-open');
    applyState(local.view(0));
  }

  function applyState(state) {
    const previous = round;
    ({ player, targets, match, round } = state);
    if (!previous || previous.number !== round.number || previous.phase === 'menu' && round.phase !== 'menu') {
      clearInput();
      hurtFlash = 0;
      tracers.length = floats.length = hurtDirs.length = 0;
      hitMarker = null;
      explosionFlash = 0;
      stepTimer = 0;
      c4BeepTimer = 0;
      defuseTickTimer = 0;
      lastHitFeedbackAt = -Infinity;
      el.shop.hidden = true;
      el.banner.hidden = true;
      el.resultScreen.hidden = true;
      el.restartBtn.disabled = false;
      el.restartBtn.textContent = local ? '重新开始' : '再来一局';
      document.getElementById('result-tip').textContent = local ? '或按 Enter / 空格 重新开始' : '双方确认后开始新一局';
    }
    if (previous?.phase !== round.phase || player.dead) clearInput();
    const autoClose = round.phase !== 'buy' && !el.shop.hidden;
    if (autoClose) el.shop.hidden = true;
    if (round.phase === 'finished') el.pause.close();
    if (!aiming()) {
      if (lockActive) releaseLock();
    } else if (autoClose || (lockRequested && previous?.phase === 'result' && round.phase === 'buy')) {
      requestLock();
    }
    if (!local && !el.shop.hidden) updateShop();
    if (round.action) mouse.held = mouse.clicked = false;
    for (const event of state.events) feedback(event);
  }

  function resultSound() {
    const { won, reason } = round.resultInfo;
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

  function feedback(event) {
    if (event.type === 'sound') return SFX.play(event.name, event.options);
    if (event.type === 'trace') return tracers.push(event);
    if (event.type === 'result') return resultSound();
    if (event.type === 'plant') {
      const byPlayer = match.side === 'attack';
      c4BeepTimer = 0.35;
      defuseTickTimer = 0;
      SFX.play('planted', { byPlayer });
      return;
    }
    const { x, y, head, damage, incoming, kill } = event;
    const label = (head ? '爆头 ' : '') + (incoming ? '−' : '') + Math.round(damage);
    floats.push({ x, y, text: label, life: 0.7, max: 0.7, incoming });
    if (incoming) {
      hurtDirs.push({ angle: event.angle, life: 1, max: 1 });
      hurtFlash = Math.min(1, hurtFlash + (kill ? 0.9 : 0.55));
      SFX.play('hurt');
      return;
    }
    const now = performance.now();
    hitMarker = { life: 0.16, max: 0.16, head, kill };
    if (kill) SFX.play('kill');
    else if (now - lastHitFeedbackAt > 35) SFX.play('hit', { head });
    lastHitFeedbackAt = now;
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
    document.getElementById('close-shop').addEventListener('click', toggleShop);
  }

  function updateShop() {
    el.balance.textContent = `$${match.money}`;
    buttons.forEach((button, i) => {
      const status = itemStatus(player, i, match.money);
      button.disabled = !!status;
      button.classList.toggle('equipped', status === '已装备');
      const item = items[i];
      const refill = player.armor?.id === item.id && player.armorLeft < item.armorValue;
      button.lastElementChild.textContent = i === pistolIndex ? '免费配发' :
        `${status || (refill ? '补满' : '')} $${item.price}`;
    });
    el.purchaseInfo.textContent = local ? `${sideName()} · ${difficulty().name}${round.number === 1 ? ' · F 阵营 / G 难度' : ''} · 存活保留枪械和剩余护甲` : `${sideName()} · 倒计时结束自动开战`;
  }

  function sideName() {
    return match.side === 'attack' ? '进攻方' : '防守方';
  }

  // ---------------------------------------------------------------- camera
  const cam = { cx: WORLD.w / 2, cy: WORLD.h / 2, scale: 32 };

  function updateCamera(actor) {
    cam.scale = clamp(viewW / 32, 24, 48);
    const halfW = viewW / (2 * cam.scale);
    const halfH = viewH / (2 * cam.scale);
    cam.cx = WORLD.w <= halfW * 2 ? WORLD.w / 2 : clamp(actor.x, halfW, WORLD.w - halfW);
    cam.cy = WORLD.h <= halfH * 2 ? WORLD.h / 2 : clamp(actor.y, halfH, WORLD.h - halfH);
  }

  const worldToScreen = (x, y) => ({
    x: (x - cam.cx) * cam.scale + viewW / 2,
    y: (y - cam.cy) * cam.scale + viewH / 2
  });

  const screenToWorld = (x, y) => ({
    x: (x - viewW / 2) / cam.scale + cam.cx,
    y: (y - viewH / 2) / cam.scale + cam.cy
  });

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

  function healthColor(ratio) {
    // 两段线性插值，半血时为黄色。
    const low = ratio < 0.5;
    const start = low ? [255, 63, 66] : [255, 220, 65];
    const end = low ? [255, 220, 65] : [50, 240, 140];
    const t = low ? ratio * 2 : ratio * 2 - 1;
    return `rgb(${start.map((v, i) => Math.round(v + (end[i] - v) * t)).join(',')})`;
  }

  function drawActor(actor, p, r) {
    const self = actor === player;
    const color = self ? '#58f4b0' : '#ff7066';
    const ratio = clamp(actor.hp / MAX_HP, 0, 1);
    ctx.save();
    ctx.translate(p.x, p.y);
    if (actor.dead) ctx.globalAlpha = 0.4;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = self ? '#10382f' : '#722929';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
    if (actor.dead) {
      ctx.beginPath();
      ctx.moveTo(-r / 2, -r / 2);
      ctx.lineTo(r / 2, r / 2);
      ctx.moveTo(-r / 2, r / 2);
      ctx.lineTo(r / 2, -r / 2);
      ctx.stroke();
      ctx.restore();
      return;
    }
    // 血环固定从正上方开始，朝向变化只旋转枪管。
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.69, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio);
    ctx.lineWidth = r * 0.23;
    ctx.strokeStyle = healthColor(ratio);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, r * ai.headRadiusRatio, 0, Math.PI * 2);
    ctx.fillStyle = self ? '#d4ffec' : '#ffb19c';
    ctx.fill();
    ctx.rotate(actor.aim);
    ctx.beginPath();
    ctx.moveTo(r, 0);
    ctx.lineTo(r * (self ? 2.2 : 1.8), 0);
    ctx.strokeStyle = actor.muzzleFlash > 0 ? '#ffe184' : color;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
  }

  function drawTargets() {
    for (const t of targets) {
      const p = worldToScreen(t.x, t.y);
      const r = t.r * cam.scale;
      drawActor(t, p, r);
      if (t.dead) continue;
      const barW = 34;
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
    const p = worldToScreen(player.x, player.y);
    const r = player.r * cam.scale;
    if (player.dead) return drawActor(player, p, r);
    if (now - player.lastHitAt < 180) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 5, 0, Math.PI * 2);
      ctx.strokeStyle = '#ff8066';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    // 空拳用真实攻击范围替代散布锥，出拳时短暂高亮。
    const unarmed = !weapon();
    const spread = deg2rad(unarmed ? melee.halfAngleDeg : spreadDegFor(getState(), player));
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

    drawActor(player, p, r);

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
      ctx.fillStyle = f.incoming ? '#ff8066' : '#ffffff';
      ctx.font = '600 12px "Cascadia Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(f.text, p.x, p.y);
      ctx.globalAlpha = 1;
    }
  }

  function drawCrosshair() {
    const state = getState();
    const spread = deg2rad(spreadDegFor(state, player));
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
    if (hurtFlash > 0.01) {
      const flash = hurtFlash;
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
    timer: document.getElementById('timer'),
    objective: document.getElementById('objective'),
    money: document.getElementById('money'),
    armor: document.getElementById('armor'),
    hp: document.getElementById('hp'),
    hint: document.getElementById('hint'),
    progress: document.getElementById('progress'),
    weapon: document.getElementById('hud-weapon'),
    weaponRow: document.getElementById('weapon-row'),
    magazine: document.getElementById('magazine'),
    lockHint: document.getElementById('lock-hint'),
    lockEnabled: document.getElementById('lock-enabled'),
    ammo: document.getElementById('hud-ammo'),
    reserve: document.getElementById('reserve'),
    reloadLabel: document.getElementById('reload-label'),
    reloadRing: document.getElementById('reload-ring'),
    banner: document.getElementById('banner'),
    bannerTitle: document.getElementById('banner-title'),
    bannerReason: document.getElementById('banner-reason'),
    bannerReward: document.getElementById('banner-reward'),
    menu: document.getElementById('menu'),
    menuSide: document.getElementById('menu-side'),
    menuDiff: document.getElementById('menu-diff'),
    menuAudio: document.getElementById('menu-audio-state'),
    pause: document.getElementById('pause'),
    pauseTitle: document.getElementById('pause-title'),
    pauseNote: document.getElementById('pause-note'),
    volume: document.getElementById('volume'),
    volumeValue: document.getElementById('volume-value'),
    mute: document.getElementById('mute'),
    leave: document.getElementById('leave'),
    quit: document.getElementById('quit'),
    resultScreen: document.getElementById('result-screen'),
    rsTitle: document.getElementById('rs-title'),
    rsSubtitle: document.getElementById('rs-subtitle'),
    rsAttack: document.querySelector('#rs-score .atk'),
    rsDefense: document.querySelector('#rs-score .def'),
    rsKills: document.getElementById('rs-kills'),
    rsAcc: document.getElementById('rs-acc'),
    rsRounds: document.getElementById('rs-rounds'),
    restartBtn: document.getElementById('restart-btn')
  };

  // ---------------------------------------------------------------- feedback ui
  function refreshAudioUi() {
    const state = SFX.getState();
    const label = state.muted ? '静音' : `${Math.round(state.volume * 100)}%`;
    el.menuAudio.textContent = label;
    el.volume.value = Math.round(state.volume * 100);
    el.volumeValue.textContent = label;
    el.mute.firstElementChild.textContent = state.muted ? '取消静音' : '静音';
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
    player.stats.forEach((s, i) => {
      const w = CFG.weapons[i] ?? melee;
      totalKills += s.kills;
      totalHits += s.hits;
      totalShots += s.shots * (w.pellets || 1);
    });
    const acc = totalShots ? `${Math.round(totalHits / totalShots * 100)}%` : '—';
    el.rsTitle.textContent = playerWon ? '胜利' : '失败';
    el.rsTitle.className = playerWon ? 'win' : 'lose';
    el.rsSubtitle.textContent = `你以${sideName()}身份作战 · ${local ? difficulty().name + "难度" : "联机 1v1"} · 先到 ${CFG.match.roundsToWin} 分获胜`;
    el.rsAttack.textContent = '进攻 ' + match.attack;
    el.rsDefense.textContent = match.defense + ' 防守';
    el.rsKills.textContent = String(totalKills);
    el.rsAcc.textContent = acc;
    el.rsRounds.textContent = String(match.attack + match.defense);
    el.resultScreen.hidden = false;
  }

  function setupUi() {
    if (!canvas.requestPointerLock) {
      el.lockEnabled.disabled = true;
      el.lockEnabled.checked = false;
    }
    el.pause.addEventListener('cancel', e => {
      e.preventDefault();
      resume();
    });
    document.getElementById('resume').addEventListener('click', resume);
    el.volume.addEventListener('input', () => {
      SFX.setVolume(el.volume.valueAsNumber / 100);
      SFX.setMuted(false);
    });
    el.volume.addEventListener('change', () => SFX.play('uiClick'));
    el.mute.addEventListener('click', () => SFX.toggleMute());
    el.leave.addEventListener('click', lobby.disconnect);
    el.quit.addEventListener('click', async () => {
      lobby.disconnect();
      try { await window.pywebview?.api?.quit_game?.(); } catch { /* 已返回主菜单 */ }
    });
    el.restartBtn.addEventListener('click', () => {
      SFX.play('uiClick');
      restart();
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
    const buying = round.phase === 'buy';
    const planted = round.phase === 'combat' && round.bomb;
    const phases = { buy: '准备', combat: planted ? `C4 · ${round.bomb.site.name} 点` : '战斗', result: '回合结算', finished: '比赛结束' };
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
    for (const side of ['attack', 'defense']) {
      el[side].classList.toggle('mine', match.side === side);
      el[side].querySelector('strong').textContent = match[side];
    }
    el.clock.textContent = finished ? '终场' : clock;
    el.phase.textContent = phases[round.phase];
    el.timer.classList.toggle('urgent', seconds <= (buying ? 3 : 10) && (buying || round.phase === 'combat'));
    el.hp.textContent = Math.max(0, Math.ceil(player.hp));
    el.hp.style.color = healthColor(clamp(player.hp / MAX_HP, 0, 1));
    el.armor.textContent = Math.ceil(player.armorLeft);
    el.money.hidden = !buying;
    el.objective.hidden = finished || round.phase === 'result' || !el.shop.hidden;
    el.progress.hidden = !round.action;
    if (finished || round.phase === 'result') {
      if (finished) showResultScreen();
      return;
    }
    if (buying) {
      el.buyClock.textContent = clock;
      el.money.textContent = `$${match.money}`;
      const setup = local && round.number === 1 ? ` · ${difficulty().name}` : '';
      el.hint.textContent = `${round.overtime ? '加时' : '第 ' + round.number + ' 回合'}${setup} · B 商店 · 自动开战`;
      return;
    }
    const site = actionSite(player, round);
    const attack = match.side === 'attack';
    const verb = attack ? '安放' : '拆除';
    if (round.action) {
      const a = round.action;
      el.progress.value = (now - a.start) / (a.end - a.start);
      el.hint.textContent = `${verb}中 · ${(Math.max(0, a.end - now) / 1000).toFixed(1)} 秒`;
    } else if (round.botAction) {
      const job = round.botAction;
      const left = (Math.max(0, job.end - now) / 1000).toFixed(1);
      el.hint.textContent = `敌方正在 ${job.site.name} 点${round.bomb ? '拆除' : '安放'} C4 · ${left} 秒`;
    } else if (player.dead) {
      el.hint.textContent = '你已阵亡 · 等待拆除或爆炸';
    } else if (site) {
      el.hint.textContent = `按住 E ${verb} C4 · ${attack ? times.plantTimeSec : times.defuseTimeSec} 秒`;
    } else if (planted) {
      el.hint.textContent = `${attack ? '守住' : '拆除'} C4　${direction(round.bomb)}`;
    } else if (round.dropped) {
      el.hint.textContent = `C4 已掉落　${direction(round.dropped)}`;
    } else {
      el.hint.textContent = `${attack ? '携带 C4' : '防守'}　${SITES.map(s => s.name + ' ' + direction(s)).join('　')}`;
    }
  }

  function updateWeaponHud(now) {
    const w = weapon();
    const st = player.ammo;
    el.weaponRow.hidden = player.dead;
    el.magazine.hidden = !w;
    if (w) {
      el.magazine.firstElementChild.style.width = 100 * st.ammo / w.mag + '%';
      el.magazine.classList.toggle('empty', !st.ammo);
      el.magazine.setAttribute('aria-valuemax', w.mag);
      el.magazine.setAttribute('aria-valuenow', st.ammo);
    }
    el.weapon.textContent = w?.name || melee.name;
    el.ammo.textContent = w ? st.ammo : now < player.nextPunchAt ? '冷却' : '就绪';
    el.ammo.classList.toggle('empty', st?.ammo === 0);
    el.reserve.textContent = w ? ` / ${st.reserve}` : '';
    el.reloadLabel.textContent = player.reloading ? '换弹中' : '';
    el.reloadRing.hidden = !player.reloading || !w || !Number.isFinite(player.reloadEnd);
    if (el.reloadRing.hidden) return;

    // now 和 reloadEnd 使用同一时钟。散弹枪每装入一发，快照给出下一发的截止时间。
    const duration = (w.reloadPerShellSec ?? w.reloadSec) * 1000;
    const progress = clamp(1 - (player.reloadEnd - now) / duration, 0, 1);
    el.reloadRing.style.left = mouse.x + 'px';
    el.reloadRing.style.top = mouse.y + 'px';
    el.reloadRing.style.setProperty('--progress', progress * 360 + 'deg');
    el.reloadRing.setAttribute('aria-valuenow', Math.round(progress * 100));
  }

  // ---------------------------------------------------------------- loop
  let last = performance.now();

  function updateFeedback(now, dt) {
    if (hurtFlash > 0) hurtFlash = Math.max(0, hurtFlash - dt * 2.4);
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

  function aimAtMouse(actor) {
    const mw = screenToWorld(mouse.x, mouse.y);
    return Math.atan2(mw.y - actor.y, mw.x - actor.x);
  }

  function sendInput() {
    const input = { type: 'input', keys: [...keys], aim: aimAtMouse(player),
      held: mouse.held, clicked: mouse.clicked };
    if (local) local.command(0, input, performance.now() + offset);
    else lobby.send(input);
    mouse.clicked = false;
  }

  const lobby = window.createLobby((state, serverTime) => {
    local = null;
    offset = serverTime - performance.now();
    applyState(state);
  }, showMenu);

  function frame(now) {
    requestAnimationFrame(frame);
    if (local && el.pause.open) return;
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    if (!el.pause.open && round.phase === 'combat' && !player.dead && (local || now >= nextInput)) {
      sendInput();
      nextInput = now + 1000 / CFG.netcode.clientInputHz;
    }
    now += offset;
    if (local && round.phase !== 'menu') {
      local.step(now, dt, actor => {
        updateCamera(actor);
        return aimAtMouse(actor);
      });
      applyState(local.view(0));
    }
    updateCamera(player);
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
    const showAim = aiming();
    canvas.classList.toggle('aiming', showAim);
    el.lockHint.hidden = !showAim || !el.lockEnabled.checked || !canvas.requestPointerLock || lockActive;
    if (showAim) drawCrosshair();

    updateMatchHud(now);
    updateWeaponHud(now);
  }

  setupUi();
  setupShop();
  showMenu();
  refreshAudioUi();
  requestAnimationFrame(frame);
})();
