// 纯 WebAudio 合成音效：不加载任何外部音频文件，首次用户操作后解锁播放。
// 对外暴露 window.SFX，游戏逻辑只通过 SFX.play(name, opts) 触发。
(() => {
  'use strict';

  const STORAGE_KEY = 'bomb-defuse-audio';
  let ctx = null;
  let master = null;
  let noiseBuffer = null;
  let volume = 0.7;
  let muted = false;
  const listeners = new Set();

  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (saved && Number.isFinite(saved.volume)) volume = Math.min(1, Math.max(0, saved.volume));
    if (saved && typeof saved.muted === 'boolean') muted = saved.muted;
  } catch (_) {
    // file:// 或隐私模式下 localStorage 可能不可用，使用默认音量即可
  }

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ volume, muted }));
    } catch (_) {
      // 忽略持久化失败
    }
  }

  function getState() {
    return { volume, muted, running: !!ctx && ctx.state === 'running' };
  }

  function notify() {
    for (const fn of listeners) {
      try {
        fn(getState());
      } catch (_) {
        // 监听器异常不影响音频
      }
    }
  }

  function buildNoise() {
    const length = Math.floor(ctx.sampleRate * 1.2);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < length; i += 1) {
      const white = Math.random() * 2 - 1;
      lastOut = 0.82 * lastOut + 0.18 * white;
      data[i] = white * 0.65 + lastOut * 0.35;
    }
    return buffer;
  }

  function ensureContext() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
    } catch (_) {
      ctx = null;
      return null;
    }
    master = ctx.createGain();
    master.gain.value = muted ? 0 : volume;
    master.connect(ctx.destination);
    noiseBuffer = buildNoise();
    return ctx;
  }

  function unlock() {
    const c = ctx || ensureContext();
    if (!c) return;
    if (c.state === 'suspended' && typeof c.resume === 'function') {
      const result = c.resume();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    }
  }

  function applyGain() {
    if (!master || !ctx) return;
    const now = ctx.currentTime;
    const target = muted ? 0 : volume;
    master.gain.cancelScheduledValues(now);
    master.gain.setTargetAtTime(target, now, 0.015);
  }

  function setMuted(value) {
    const next = !!value;
    if (next === muted) return;
    muted = next;
    applyGain();
    persist();
    notify();
  }

  function toggleMute() {
    setMuted(!muted);
  }

  function setVolume(value) {
    const next = Math.min(1, Math.max(0, Math.round(value * 100) / 100));
    if (next === volume) return;
    volume = next;
    applyGain();
    persist();
    notify();
  }

  function changeVolume(delta) {
    setVolume(volume + delta);
  }

  function onChange(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  // ------------------------------------------------------------ synth helpers
  function canPlay() {
    return !!ctx && !!noiseBuffer && !!master && !muted;
  }

  function noise({ type = 'lowpass', freq = 1000, q = 0.8, dur = 0.1, gain = 0.3, attack = 0.002, delay = 0, sweepTo = null, rate = 1 } = {}) {
    if (!canPlay()) return;
    const t0 = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;
    src.playbackRate.value = rate;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(Math.max(20, freq), t0);
    if (sweepTo) filter.frequency.exponentialRampToValueAtTime(Math.max(20, sweepTo), t0 + dur);
    filter.Q.value = q;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, t0);
    amp.gain.linearRampToValueAtTime(gain, t0 + Math.min(attack, dur * 0.5));
    amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter).connect(amp).connect(master);
    src.start(t0, Math.random() * 0.5);
    src.stop(t0 + dur + 0.03);
  }

  function tone({ type = 'sine', freq = 440, freqTo = null, dur = 0.15, gain = 0.2, attack = 0.004, delay = 0 } = {}) {
    if (!canPlay()) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), t0);
    if (freqTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqTo), t0 + dur);
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, t0);
    amp.gain.linearRampToValueAtTime(gain, t0 + Math.min(attack, dur * 0.5));
    amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(amp).connect(master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  // 每把枪的音色参数：枪口噪声 + 低频枪身
  const GUNS = {
    pistol:          { nFreq: 1700, nQ: 0.8, nDur: 0.09, nGain: 0.42, nSweep: 650,  tFrom: 190, tTo: 75,  tDur: 0.08, tGain: 0.5 },
    precision_rifle: { nFreq: 1300, nQ: 0.7, nDur: 0.24, nGain: 0.55, nSweep: 420,  tFrom: 135, tTo: 45,  tDur: 0.18, tGain: 0.65 },
    smg:             { nFreq: 2400, nQ: 1.2, nDur: 0.05, nGain: 0.32, nSweep: 1100, tFrom: 240, tTo: 110, tDur: 0.05, tGain: 0.28 },
    rifle:           { nFreq: 1500, nQ: 0.7, nDur: 0.13, nGain: 0.48, nSweep: 560,  tFrom: 160, tTo: 60,  tDur: 0.12, tGain: 0.58 },
    shotgun:         { nFreq: 900,  nQ: 0.5, nDur: 0.32, nGain: 0.78, nSweep: 200,  tFrom: 95,  tTo: 35,  tDur: 0.26, tGain: 0.8, crack: 0.28 }
  };

  function gunshot(weaponId, scale = 1, far = false) {
    const g = GUNS[weaponId] || GUNS.pistol;
    noise({ type: 'bandpass', freq: g.nFreq, q: g.nQ, dur: g.nDur, gain: g.nGain * scale, sweepTo: g.nSweep });
    tone({ type: 'triangle', freq: g.tFrom, freqTo: g.tTo, dur: g.tDur, gain: g.tGain * scale });
    if (g.crack) noise({ type: 'bandpass', freq: 2600, q: 1.4, dur: 0.07, gain: g.crack * scale });
    if (far) noise({ type: 'lowpass', freq: 700, q: 0.6, dur: g.nDur + 0.08, gain: g.nGain * scale * 0.45, sweepTo: 200 });
  }

  const sounds = {
    gunshot({ weapon }) {
      gunshot(weapon, 1);
    },
    punch({ hit }) {
      noise({ type: 'bandpass', freq: 1250, sweepTo: 260, dur: 0.14, attack: 0.025, gain: 0.32 });
      if (hit) tone({ type: 'triangle', freq: 150, freqTo: 42, dur: 0.12, gain: 0.48, delay: 0.03 });
    },
    enemyShot({ weapon, distance = 10 }) {
      const atten = Math.min(0.6, Math.max(0.08, 0.75 * (1 - distance / 26)));
      gunshot(weapon, atten, true);
    },
    footstep() {
      const rate = 0.8 + Math.random() * 0.35;
      noise({ type: 'lowpass', freq: 430, q: 0.6, dur: 0.08, gain: 0.2, sweepTo: 150, rate });
      tone({ type: 'sine', freq: 78, freqTo: 48, dur: 0.06, gain: 0.12 });
    },
    hit({ head = false }) {
      tone({ type: 'square', freq: head ? 1500 : 1050, freqTo: head ? 1950 : 1180, dur: 0.05, gain: 0.13 });
      if (head) tone({ type: 'sine', freq: 2500, dur: 0.06, gain: 0.1, delay: 0.02 });
    },
    kill() {
      tone({ type: 'square', freq: 880, dur: 0.06, gain: 0.13 });
      tone({ type: 'square', freq: 1320, dur: 0.1, gain: 0.14, delay: 0.06 });
    },
    hurt() {
      tone({ type: 'sawtooth', freq: 210, freqTo: 70, dur: 0.2, gain: 0.22 });
      noise({ type: 'lowpass', freq: 800, q: 0.6, dur: 0.14, gain: 0.22, sweepTo: 180 });
    },
    reloadStart() {
      noise({ type: 'bandpass', freq: 2200, q: 2, dur: 0.04, gain: 0.2 });
      noise({ type: 'bandpass', freq: 1300, q: 1.5, dur: 0.05, gain: 0.16, delay: 0.12 });
    },
    shell() {
      noise({ type: 'bandpass', freq: 2600, q: 2.4, dur: 0.035, gain: 0.18 });
      tone({ type: 'triangle', freq: 330, freqTo: 220, dur: 0.04, gain: 0.07 });
    },
    reloadEnd() {
      noise({ type: 'bandpass', freq: 2400, q: 2, dur: 0.04, gain: 0.22 });
      noise({ type: 'bandpass', freq: 1500, q: 1.6, dur: 0.05, gain: 0.2, delay: 0.08 });
      tone({ type: 'square', freq: 520, freqTo: 720, dur: 0.05, gain: 0.07, delay: 0.08 });
    },
    switchWeapon() {
      noise({ type: 'bandpass', freq: 1900, q: 1.8, dur: 0.05, gain: 0.16 });
      tone({ type: 'triangle', freq: 420, freqTo: 300, dur: 0.04, gain: 0.06 });
    },
    planted({ byPlayer = false } = {}) {
      if (byPlayer) {
        tone({ type: 'square', freq: 660, dur: 0.1, gain: 0.12 });
        tone({ type: 'square', freq: 880, dur: 0.1, gain: 0.12, delay: 0.13 });
        tone({ type: 'square', freq: 1320, dur: 0.18, gain: 0.13, delay: 0.26 });
      } else {
        tone({ type: 'sawtooth', freq: 520, freqTo: 420, dur: 0.14, gain: 0.14 });
        tone({ type: 'sawtooth', freq: 440, freqTo: 340, dur: 0.2, gain: 0.14, delay: 0.16 });
      }
    },
    c4Beep({ urgent = false } = {}) {
      tone({ type: 'square', freq: urgent ? 1560 : 1180, dur: urgent ? 0.055 : 0.07, gain: urgent ? 0.12 : 0.1 });
    },
    defuseTick() {
      tone({ type: 'square', freq: 760, dur: 0.035, gain: 0.08 });
      noise({ type: 'highpass', freq: 2600, dur: 0.02, gain: 0.06 });
    },
    explode() {
      noise({ type: 'lowpass', freq: 1400, q: 0.4, dur: 1.15, gain: 0.9, sweepTo: 80, attack: 0.008 });
      tone({ type: 'sine', freq: 95, freqTo: 26, dur: 0.95, gain: 0.8 });
      noise({ type: 'lowpass', freq: 3200, q: 0.6, dur: 0.18, gain: 0.5, sweepTo: 400 });
    },
    defuseDone() {
      tone({ type: 'square', freq: 540, dur: 0.09, gain: 0.12 });
      tone({ type: 'square', freq: 810, dur: 0.12, gain: 0.12, delay: 0.1 });
    },
    roundStart() {
      tone({ type: 'triangle', freq: 440, dur: 0.12, gain: 0.14 });
      tone({ type: 'triangle', freq: 660, dur: 0.18, gain: 0.14, delay: 0.12 });
    },
    roundWin() {
      [523, 659, 784, 1047].forEach((f, i) => tone({ type: 'triangle', freq: f, dur: i === 3 ? 0.3 : 0.14, gain: 0.14, delay: i * 0.11 }));
    },
    roundLose() {
      [392, 330, 262].forEach((f, i) => tone({ type: 'sawtooth', freq: f, dur: 0.22, gain: 0.1, delay: i * 0.14 }));
    },
    matchWin() {
      [523, 659, 784, 1047, 1319].forEach((f, i) => tone({ type: 'triangle', freq: f, dur: i === 4 ? 0.45 : 0.16, gain: 0.15, delay: i * 0.12 }));
    },
    matchLose() {
      [392, 349, 294, 220].forEach((f, i) => tone({ type: 'sawtooth', freq: f, dur: i === 3 ? 0.4 : 0.2, gain: 0.11, delay: i * 0.15 }));
    },
    uiClick() {
      tone({ type: 'square', freq: 720, freqTo: 900, dur: 0.035, gain: 0.07 });
    }
  };

  function play(name, opts = {}) {
    if (!ctx || muted) return;
    const fn = sounds[name];
    if (!fn) return;
    try {
      fn(opts || {});
    } catch (_) {
      // 音频节点异常不影响游戏流程
    }
  }

  window.SFX = {
    unlock,
    play,
    getState,
    isMuted: () => muted,
    setMuted,
    toggleMute,
    setVolume,
    changeVolume,
    onChange
  };

  // 首次用户操作（按键 / 指针 / 触摸）时创建并恢复 AudioContext
  window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
  window.addEventListener('keydown', unlock, { capture: true });
  window.addEventListener('touchstart', unlock, { capture: true, passive: true });
})();
