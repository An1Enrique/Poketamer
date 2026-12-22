const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const bubbleEl = document.getElementById('bubble');
const xpToastEl = document.getElementById('xp-toast');

// Offscreen canvas used for white silhouette flash during evolution
const flashCanvas = document.createElement('canvas');
flashCanvas.width = 260;
flashCanvas.height = 260;
const flashCtx = flashCanvas.getContext('2d');

const WIN_SIZE = 260;
const ANCHOR_X = 130;
const PMD_FRAME_MS = 1000 / 60;

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const rand = (min, max) => min + Math.random() * (max - min);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// PMD 8-direction row index mapping:
// 0: Down, 1: DownRight, 2: Right, 3: UpRight, 4: Up, 5: UpLeft, 6: Left, 7: DownLeft
function vectorToDir(dx, dy) {
  if (Math.hypot(dx, dy) < 0.001) return 0;
  const angle = Math.atan2(dy, dx);
  const octant = Math.round(angle / (Math.PI / 4));
  const map = {
    0: 2,
    1: 1,
    2: 0,
    3: 7,
    4: 6,
    '-4': 6,
    '-3': 5,
    '-2': 4,
    '-1': 3,
  };
  return map[octant] ?? 0;
}

function getAnchorY() {
  // Keeps every Pokémon's feet + shadow neatly above the bottom edge at 2x, 3x, and 4x
  return WIN_SIZE - 18 - 18 * state.pixelScale;
}

/* ---------------- Retro 8-bit audio ---------------- */

let audioCtx = null;
let soundEnabled = true;

const SOUNDS = {
  chirp: [
    [523, 0, 0.06, 'square'],
    [659, 0.055, 0.06, 'square'],
    [784, 0.11, 0.09, 'square'],
  ],
  hop: [
    [330, 0, 0.05, 'square'],
    [554, 0.05, 0.08, 'square'],
  ],
  fly: [
    [294, 0, 0.06, 'triangle'],
    [440, 0.05, 0.07, 'triangle'],
    [587, 0.11, 0.1, 'triangle'],
  ],
  dash: [
    [392, 0, 0.04, 'sawtooth'],
    [523, 0.04, 0.04, 'sawtooth'],
    [784, 0.08, 0.07, 'sawtooth'],
  ],
  spin: [
    [440, 0, 0.04, 'square'],
    [554, 0.04, 0.04, 'square'],
    [659, 0.08, 0.04, 'square'],
    [880, 0.12, 0.09, 'square'],
  ],
  eat: [
    [262, 0, 0.06, 'triangle'],
    [330, 0.08, 0.06, 'triangle'],
    [392, 0.16, 0.08, 'triangle'],
  ],
  sleep: [
    [392, 0, 0.09, 'triangle'],
    [330, 0.1, 0.09, 'triangle'],
    [262, 0.2, 0.14, 'triangle'],
  ],
  grab: [
    [494, 0, 0.04, 'square'],
    [370, 0.045, 0.06, 'square'],
  ],
  land: [
    [247, 0, 0.05, 'triangle'],
    [196, 0.05, 0.07, 'triangle'],
  ],
  evolve_start: [
    [392, 0, 0.09, 'square'],
    [494, 0.1, 0.09, 'square'],
    [587, 0.2, 0.09, 'square'],
    [784, 0.3, 0.14, 'square'],
  ],
  evolve_done: [
    [523, 0, 0.08, 'square'],
    [659, 0.08, 0.08, 'square'],
    [784, 0.16, 0.08, 'square'],
    [1046, 0.25, 0.24, 'square'],
    [784, 0.5, 0.08, 'square'],
    [1046, 0.59, 0.32, 'square'],
  ],
};

function playSound(name) {
  if (!soundEnabled) return;
  try {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const notes = SOUNDS[name];
    if (!notes) return;
    const now = audioCtx.currentTime + 0.01;
    for (const [freq, offset, dur, type] of notes) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const t = now + offset;
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.03, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }
  } catch {
    // Ignore autoplay restrictions before first interaction
  }
}

/* ---------------- Speech Bubble, EXP Toast & Pixel Particles ---------------- */

let bubbleTimer = null;
let xpToastTimer = null;

function say(text, ms = 2000) {
  bubbleEl.textContent = text;
  bubbleEl.classList.add('show');
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(() => bubbleEl.classList.remove('show'), ms);
}

function showXpToast(text, ms = 2200) {
  xpToastEl.textContent = text;
  xpToastEl.classList.add('show');
  clearTimeout(xpToastTimer);
  xpToastTimer = setTimeout(() => xpToastEl.classList.remove('show'), ms);
}

const particles = [];

function speciesParticleKind() {
  const line = currentSpecies()?.line;
  if (line === 'raikou') return 'bolt';
  if (line === 'infernape') return 'ember';
  if (line === 'snivy') return 'leaf';
  return 'sparkle';
}

function spawnParticles(kind, count = 4) {
  const ay = getAnchorY();
  for (let i = 0; i < count; i++) {
    const isBerry = kind === 'berry';
    particles.push({
      kind,
      x: isBerry ? ANCHOR_X + rand(-10, 10) : ANCHOR_X + rand(-28, 28),
      y: isBerry ? ay - 62 : ay - 30 + rand(-14, 8),
      vx: isBerry ? rand(-6, 6) : rand(-24, 24),
      vy: isBerry ? 52 : rand(-52, -26),
      life: 0,
      maxLife: isBerry ? 0.85 : rand(0.75, 1.25),
      size: kind === 'zzz' ? 12 : rand(4, 7),
    });
  }
}

let zzzCooldown = 0;

function updateAndDrawParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life += dt;
    if (p.life >= p.maxLife) {
      particles.splice(i, 1);
      continue;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.kind === 'berry') p.vy += 80 * dt;

    const alpha = 1 - p.life / p.maxLife;
    ctx.save();
    ctx.globalAlpha = clamp(alpha * 1.25, 0, 1);
    const px = Math.round(p.x);
    const py = Math.round(p.y);

    if (p.kind === 'zzz') {
      ctx.font = `bold ${Math.round(p.size + p.life * 4)}px Consolas, monospace`;
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#26222e';
      ctx.strokeText('Z', px, py);
      ctx.fillStyle = '#bfe8ff';
      ctx.fillText('Z', px, py);
    } else if (p.kind === 'heart') {
      const s = 2;
      ctx.fillStyle = '#ff5b8a';
      const bits = [
        [1, 0], [3, 0],
        [0, 1], [1, 1], [2, 1], [3, 1], [4, 1],
        [0, 2], [1, 2], [2, 2], [3, 2], [4, 2],
        [1, 3], [2, 3], [3, 3],
        [2, 4],
      ];
      for (const [bx, by] of bits) ctx.fillRect(px + bx * s, py + by * s, s, s);
    } else if (p.kind === 'berry') {
      const s = 2;
      ctx.fillStyle = '#53c653';
      ctx.fillRect(px + s, py - s, s * 2, s);
      ctx.fillStyle = '#ff4d6d';
      ctx.fillRect(px, py, s * 4, s * 3);
      ctx.fillRect(px + s, py + s * 3, s * 2, s);
      ctx.fillStyle = '#ffd1dc';
      ctx.fillRect(px + s, py + s, s, s);
    } else if (p.kind === 'bolt') {
      const s = 2;
      ctx.fillStyle = '#ffe548';
      ctx.fillRect(px + s, py, s * 2, s);
      ctx.fillRect(px, py + s, s * 2, s);
      ctx.fillRect(px + s, py + s * 2, s * 2, s);
      ctx.fillRect(px, py + s * 3, s * 2, s);
    } else if (p.kind === 'ember') {
      const s = 2;
      ctx.fillStyle = '#ff6b2b';
      ctx.fillRect(px, py, s * 2, s * 2);
      ctx.fillStyle = '#ffe159';
      ctx.fillRect(px + 1, py + 1, s, s);
    } else if (p.kind === 'leaf') {
      const s = 2;
      ctx.fillStyle = '#5cd669';
      ctx.fillRect(px + s, py, s * 2, s);
      ctx.fillRect(px, py + s, s * 3, s);
      ctx.fillRect(px + s, py + s * 2, s, s);
    } else {
      // sparkle
      const s = 2;
      ctx.fillStyle = '#ffe566';
      ctx.fillRect(px, py - s, s, s * 3);
      ctx.fillRect(px - s, py, s * 3, s);
    }
    ctx.restore();
  }
}

/* ---------------- Catalog & On-Demand Spritesheet Cache ---------------- */

let catalog = null;
const loadedSpecies = {}; // id -> { animName: { ...meta, img } }

function currentSpecies() {
  return catalog?.pokemon?.[state.pokemonId] || null;
}

async function ensureSpeciesLoaded(id) {
  if (loadedSpecies[id]) return loadedSpecies[id];
  const spec = catalog?.pokemon?.[id];
  if (!spec) throw new Error(`Unknown Pokémon ID: ${id}`);

  const sheets = {};
  await Promise.all(
    Object.entries(spec.animations).map(
      ([name, meta]) =>
        new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => {
            sheets[name] = { ...meta, img };
            resolve();
          };
          img.onerror = reject;
          img.src = meta.file;
        })
    )
  );
  loadedSpecies[id] = sheets;
  return sheets;
}

function resolveRoleAnim(role) {
  const spec = currentSpecies();
  if (!spec) return 'Idle';
  const mapped = spec.roles?.[role];
  const sheets = loadedSpecies[state.pokemonId] || {};
  if (mapped && sheets[mapped]) return mapped;
  if (sheets[role]) return role;
  return spec.roles?.idle || Object.keys(sheets)[0] || 'Idle';
}

const anim = {
  name: 'Idle',
  dir: 0,
  frame: 0,
  timerMs: 0,
  loop: true,
  speedMult: 1,
  onComplete: null,
};

function setRoleAnim(role, { dir = anim.dir, loop = true, speedMult = 1, reset = false, onComplete = null } = {}) {
  const name = resolveRoleAnim(role);
  if (anim.name !== name || reset) {
    anim.name = name;
    anim.frame = 0;
    anim.timerMs = 0;
  }
  anim.dir = dir;
  anim.loop = loop;
  anim.speedMult = speedMult;
  anim.onComplete = onComplete;
}

function advanceAnim(dtMs) {
  const sheets = loadedSpecies[state.pokemonId];
  const sheet = sheets?.[anim.name];
  if (!sheet) return;
  const durations = sheet.durations;
  const curDurMs = Math.max(16, ((durations[anim.frame] || 6) * PMD_FRAME_MS) / anim.speedMult);
  anim.timerMs += dtMs;

  if (anim.timerMs >= curDurMs) {
    anim.timerMs -= curDurMs;
    if (anim.frame + 1 < sheet.cols) {
      anim.frame += 1;
    } else if (anim.loop) {
      anim.frame = 0;
    } else {
      const cb = anim.onComplete;
      anim.onComplete = null;
      if (cb) cb();
    }
  }
}

/* ---------------- Desktop Pet State & Movement AI ---------------- */

const state = {
  pokemonId: '0149',
  pixelScale: 3,
  followCursor: false,
  desktopOnly: false,
  evolutionMode: false,
  xp: 0,
  lastPetXpAt: 0,
  desktop: null,
  x: 0,
  y: 0,
  vy: 0, // gravity fall velocity for ground Pokémon dropped mid-air
  mode: 'idle', // idle | walk | dash | fly | hover | sleep | hop | spin | eat | grabbed | glide_down | fall | evolving
  modeUntil: 0,
  targetX: 0,
  targetY: 0,
  waypoints: [],
  flightSpeed: 190,
  walkSpeed: 88,
  dashSpeed: 210,
  bobPhase: 0,
  cursor: null,
  lastWinSyncX: null,
  lastWinSyncY: null,
  onLandCallback: null,
  evo: null, // { fromId, toId, elapsed, duration, phaseSoundDone }
};

function canCurrentFly() {
  return Boolean(currentSpecies()?.canFly);
}

function getGroundY() {
  if (!state.desktop) return state.y;
  const wa = state.desktop.work_area;
  // Keep bottom of the 260x260 window flush with work_area bottom so feet are NEVER clipped by taskbar/Dock!
  return wa.y + wa.height - state.desktop.win_height;
}

function getBounds() {
  const wa = state.desktop.work_area;
  const sf = state.desktop.scale_factor || 1;
  const pad = Math.round(14 * sf);
  return {
    minX: wa.x + pad,
    maxX: Math.max(wa.x + pad, wa.x + wa.width - state.desktop.win_width - pad),
    minY: wa.y + pad,
    maxY: getGroundY(),
  };
}

function syncHitbox() {
  const s = state.pixelScale;
  const ay = getAnchorY();
  const w = Math.min(220, Math.round(46 * s + 18));
  const h = Math.min(220, Math.round(52 * s + 20));
  const x = Math.round(ANCHOR_X - w / 2);
  const y = Math.round(clamp(ay - h / 2, 10, WIN_SIZE - h));
  invoke('set_hitbox', { x, y, w, h }).catch(() => {});
}

function pushWindowPos(force = false) {
  const rx = Math.round(state.x);
  const ry = Math.round(state.y);
  if (force || rx !== state.lastWinSyncX || ry !== state.lastWinSyncY) {
    state.lastWinSyncX = rx;
    state.lastWinSyncY = ry;
    invoke('set_window_pos', { x: rx, y: ry }).catch(() => {});
  }
}

/* ---------------- Evolution Logic ---------------- */

function gainXp(amount, sourceLabel = '') {
  if (!state.evolutionMode) return;
  const spec = currentSpecies();
  if (!spec || !spec.evolvesTo) return;

  state.xp = Math.min(spec.evolveXp, state.xp + amount);
  invoke('sync_progress', { pokemonId: state.pokemonId, xp: state.xp }).catch(() => {});

  const nextSpec = catalog.pokemon[spec.evolvesTo];
  if (state.xp >= spec.evolveXp) {
    showXpToast(`¡${spec.name} listo → ${nextSpec.name}! ✨`, 2600);
    if (state.mode !== 'evolving' && state.mode !== 'grabbed') {
      setTimeout(() => {
        if (state.evolutionMode && state.pokemonId === spec.id && state.xp >= spec.evolveXp && state.mode !== 'evolving') {
          startEvolution();
        }
      }, 1100);
    }
  } else {
    showXpToast(`+${amount} cariño (${state.xp}/${spec.evolveXp})${sourceLabel ? ' ' + sourceLabel : ''}`, 2100);
  }
}

async function startEvolution() {
  const spec = currentSpecies();
  if (!spec || !spec.evolvesTo || state.mode === 'evolving') return;
  const nextId = spec.evolvesTo;
  const nextSpec = catalog.pokemon[nextId];
  if (!nextSpec) return;

  // Preload target evolution spritesheet before starting animation
  await ensureSpeciesLoaded(nextId);

  state.mode = 'evolving';
  state.waypoints = [];
  state.evo = {
    fromId: spec.id,
    toId: nextId,
    elapsed: 0,
    duration: 3.1,
  };
  setRoleAnim('idle', { dir: 0, loop: true, speedMult: 1.0, reset: true });
  say(`¡¿Qué?! ¡${spec.name} evoluciona!`, 3200);
  playSound('evolve_start');
  spawnParticles('sparkle', 8);
  invoke('set_sleeping_state', { sleeping: false }).catch(() => {});
}

function finishEvolution() {
  if (!state.evo) return;
  const nextId = state.evo.toId;
  const nextSpec = catalog.pokemon[nextId];
  state.evo = null;
  state.pokemonId = nextId;
  state.xp = 0;

  invoke('sync_progress', { pokemonId: nextId, xp: 0 }).catch(() => {});
  playSound('evolve_done');
  spawnParticles('sparkle', 10);
  spawnParticles('heart', 6);
  say(`¡Evolucionó a ${nextSpec.name}! ✨`, 3000);
  syncHitbox();
  startHop();
}

async function selectPokemon(id) {
  if (!catalog?.pokemon?.[id]) return;
  await ensureSpeciesLoaded(id);
  state.pokemonId = id;
  state.xp = 0;
  state.evo = null;
  state.waypoints = [];
  syncHitbox();

  const groundY = getGroundY();
  if (!canCurrentFly() && state.y < groundY - 12) {
    state.y = groundY;
    pushWindowPos(true);
  }

  const spec = currentSpecies();
  say(`¡${spec.name}! ✨`, 1800);
  spawnParticles(speciesParticleKind(), 6);
  playSound('chirp');
  startHop();
}

/* ---------------- Actions ---------------- */

function enterIdle(durationMs = rand(2400, 5600), dir = null) {
  state.mode = 'idle';
  state.modeUntil = performance.now() + durationMs;
  const chosenDir = dir !== null ? dir : pick([0, 1, 7, 2, 6]);
  setRoleAnim('idle', { dir: chosenDir, loop: true, speedMult: 0.9 });
  invoke('set_sleeping_state', { sleeping: false }).catch(() => {});
}

function startWalk() {
  if (!state.desktop) return;
  const bounds = getBounds();
  const groundY = getGroundY();

  if (Math.abs(state.y - groundY) > 16) {
    if (canCurrentFly()) startGlideDown(() => startWalk());
    else startFall(() => startWalk());
    return;
  }

  let tx = rand(bounds.minX, bounds.maxX);
  if (Math.abs(tx - state.x) < 140) {
    tx = state.x < (bounds.minX + bounds.maxX) / 2 ? bounds.maxX - 40 : bounds.minX + 40;
  }
  state.mode = 'walk';
  state.targetX = clamp(tx, bounds.minX, bounds.maxX);
  state.targetY = groundY;
  const dir = state.targetX >= state.x ? 2 : 6;
  setRoleAnim('walk', { dir, loop: true, speedMult: 1.05 });
  invoke('set_sleeping_state', { sleeping: false }).catch(() => {});
}

function startDash() {
  if (!state.desktop) return;
  const bounds = getBounds();
  const groundY = getGroundY();

  if (Math.abs(state.y - groundY) > 16) {
    if (canCurrentFly()) startGlideDown(() => startDash());
    else startFall(() => startDash());
    return;
  }

  let tx = rand(bounds.minX, bounds.maxX);
  if (Math.abs(tx - state.x) < 240) {
    tx = state.x < (bounds.minX + bounds.maxX) / 2 ? bounds.maxX - 40 : bounds.minX + 40;
  }
  state.mode = 'dash';
  state.targetX = clamp(tx, bounds.minX, bounds.maxX);
  state.targetY = groundY;
  const dir = state.targetX >= state.x ? 2 : 6;
  setRoleAnim('dash', { dir, loop: true, speedMult: 1.25 });
  playSound('dash');
  spawnParticles(speciesParticleKind(), 5);
  invoke('set_sleeping_state', { sleeping: false }).catch(() => {});
}

function startFlight(waypointCount = null) {
  if (!state.desktop) return;
  if (!canCurrentFly()) {
    startDash();
    return;
  }
  const bounds = getBounds();
  const count = waypointCount ?? (Math.random() < 0.55 ? 2 : 1);
  const wps = [];

  let prevX = state.x;
  let prevY = state.y;
  for (let i = 0; i < count; i++) {
    let wx = rand(bounds.minX, bounds.maxX);
    let wy = rand(bounds.minY, bounds.minY + (bounds.maxY - bounds.minY) * 0.65);
    if (Math.hypot(wx - prevX, wy - prevY) < 220) {
      wx = prevX < (bounds.minX + bounds.maxX) / 2 ? bounds.maxX - 60 : bounds.minX + 60;
    }
    wps.push({ x: clamp(wx, bounds.minX, bounds.maxX), y: clamp(wy, bounds.minY, bounds.maxY) });
    prevX = wx;
    prevY = wy;
  }

  state.waypoints = wps;
  const first = state.waypoints.shift();
  state.targetX = first.x;
  state.targetY = first.y;
  state.mode = 'fly';
  state.flightSpeed = rand(175, 240) * (state.desktop.scale_factor || 1);
  const dir = vectorToDir(state.targetX - state.x, state.targetY - state.y);
  setRoleAnim('fly', { dir, loop: true, speedMult: 1.15 });
  playSound('fly');
  invoke('set_sleeping_state', { sleeping: false }).catch(() => {});
}

function startGlideDown(onLand = null) {
  if (!state.desktop) return;
  const bounds = getBounds();
  state.mode = 'glide_down';
  state.targetX = clamp(state.x + rand(-90, 90), bounds.minX, bounds.maxX);
  state.targetY = getGroundY();
  state.onLandCallback = onLand;
  const dir = vectorToDir(state.targetX - state.x, state.targetY - state.y);
  setRoleAnim('fly', { dir, loop: true, speedMult: 1.0 });
  invoke('set_sleeping_state', { sleeping: false }).catch(() => {});
}

function startFall(onLand = null) {
  state.mode = 'fall';
  state.vy = 40;
  state.onLandCallback = onLand;
  setRoleAnim('hop', { dir: 0, loop: true, speedMult: 0.8 });
  invoke('set_sleeping_state', { sleeping: false }).catch(() => {});
}

function startHover(durationMs = rand(1600, 3200)) {
  state.mode = 'hover';
  state.modeUntil = performance.now() + durationMs;
  const dir = pick([0, 1, 7]);
  setRoleAnim('fly', { dir, loop: true, speedMult: 0.9 });
}

function startSleep(durationMs = rand(14000, 26000), manual = false) {
  const groundY = getGroundY();
  if (Math.abs(state.y - groundY) > 16) {
    if (canCurrentFly()) startGlideDown(() => startSleep(durationMs, manual));
    else startFall(() => startSleep(durationMs, manual));
    return;
  }
  state.mode = 'sleep';
  state.modeUntil = manual ? Infinity : performance.now() + durationMs;
  setRoleAnim('sleep', { dir: 0, loop: true, speedMult: 0.85, reset: true });
  playSound('sleep');
  invoke('set_sleeping_state', { sleeping: true }).catch(() => {});
}

function wakeUp(sayHi = true) {
  if (state.mode !== 'sleep') return;
  invoke('set_sleeping_state', { sleeping: false }).catch(() => {});
  playSound('hop');
  if (sayHi) say(pick(['¡Mmm!', '¡Despierto!', pick(currentSpecies()?.phrases || ['¡Hola!'])]), 1500);
  startHop();
}

function startHop() {
  state.mode = 'hop';
  playSound('hop');
  spawnParticles(speciesParticleKind(), 4);
  setRoleAnim('hop', {
    dir: 0,
    loop: false,
    speedMult: 1.0,
    reset: true,
    onComplete: () => enterIdle(rand(1800, 3800), 0),
  });
}

function startSpin() {
  state.mode = 'spin';
  playSound('spin');
  spawnParticles('heart', 4);
  setRoleAnim('spin', {
    dir: 0,
    loop: false,
    speedMult: 1.0,
    reset: true,
    onComplete: () => enterIdle(rand(1800, 3500), 0),
  });
}

function startFeed() {
  if (state.mode === 'evolving') return;
  const groundY = getGroundY();
  if (Math.abs(state.y - groundY) > 16 && !canCurrentFly()) {
    startFall(() => startFeed());
    return;
  }
  state.mode = 'eat';
  playSound('eat');
  spawnParticles('berry', 1);
  spawnParticles('heart', 4);
  say(pick(['¡Ñam ñam! 🍓', '¡Qué rica!', '¡Gracias! 💖']), 1700);
  setRoleAnim('eat', {
    dir: 0,
    loop: false,
    speedMult: 0.9,
    reset: true,
    onComplete: () => enterIdle(rand(1800, 3400), 0),
  });
  gainXp(20, '🍓');
}

function chooseNextAction() {
  if (state.followCursor || state.mode === 'evolving') return;

  const groundY = getGroundY();
  const inAir = Math.abs(state.y - groundY) > 18;

  if (inAir) {
    if (!canCurrentFly()) {
      startFall();
      return;
    }
    const r = Math.random();
    if (r < 0.45) startFlight(1);
    else if (r < 0.65) startHover();
    else startGlideDown();
    return;
  }

  const r = Math.random();
  if (canCurrentFly()) {
    if (r < 0.34) startWalk();
    else if (r < 0.72) startFlight();
    else if (r < 0.86) startSleep();
    else if (r < 0.94) startHop();
    else startSpin();
  } else {
    if (r < 0.42) startWalk();
    else if (r < 0.68) startDash();
    else if (r < 0.83) startSleep();
    else if (r < 0.93) startHop();
    else startSpin();
  }
}

let dashParticleTimer = 0;

function updateBehavior(dt, now) {
  if (!state.desktop || state.mode === 'grabbed') return;

  if (state.mode === 'evolving' && state.evo) {
    state.evo.elapsed += dt;
    if (Math.random() < dt * 8) {
      spawnParticles('sparkle', 1);
    }
    if (state.evo.elapsed >= state.evo.duration) {
      finishEvolution();
    }
    return;
  }

  const sf = state.desktop.scale_factor || 1;
  const groundY = getGroundY();

  // Follow-cursor mode
  if (state.followCursor && state.cursor && !['hop', 'spin', 'eat'].includes(state.mode)) {
    const ay = getAnchorY();
    const centerX = state.x + ANCHOR_X * sf;
    const centerY = state.y + ay * sf;
    const dx = state.cursor.x - centerX;
    const dy = canCurrentFly() ? state.cursor.y - centerY : 0;
    const dist = Math.hypot(dx, dy);
    const keepDist = 92 * sf;

    if (dist > keepDist) {
      const speed = clamp(dist * 1.4, 130 * sf, 340 * sf);
      const step = Math.min(dist - keepDist, speed * dt);
      state.x += (dx / dist) * step;
      if (canCurrentFly()) {
        state.y = Math.min(state.y + (dy / dist) * step, groundY);
      } else {
        state.y = groundY;
      }

      const dir = vectorToDir(dx, canCurrentFly() ? state.cursor.y - centerY : 0);
      const nearGround = !canCurrentFly() || (Math.abs(state.y - groundY) < 12 && Math.abs(dy) < 40 * sf);
      const role = nearGround ? (dist > 280 * sf ? 'dash' : 'walk') : 'fly';
      const targetAnim = resolveRoleAnim(role);
      if (anim.name !== targetAnim || anim.dir !== dir) {
        setRoleAnim(role, { dir, loop: true, speedMult: 1.2 });
      }
      pushWindowPos();
    } else {
      const dir = vectorToDir(state.cursor.x - centerX, state.cursor.y - centerY);
      const inAir = canCurrentFly() && Math.abs(state.y - groundY) > 14;
      const role = inAir ? 'fly' : 'idle';
      const targetAnim = resolveRoleAnim(role);
      if (anim.name !== targetAnim || anim.dir !== dir) {
        setRoleAnim(role, { dir, loop: true, speedMult: 0.9 });
      }
    }
    return;
  }

  switch (state.mode) {
    case 'walk': {
      const dx = state.targetX - state.x;
      const step = state.walkSpeed * sf * dt;
      if (Math.abs(dx) <= step) {
        state.x = state.targetX;
        state.y = groundY;
        pushWindowPos();
        enterIdle(rand(2000, 4800), dx >= 0 ? 1 : 7);
      } else {
        state.x += Math.sign(dx) * step;
        state.y = groundY;
        pushWindowPos();
      }
      break;
    }

    case 'dash': {
      const dx = state.targetX - state.x;
      const step = state.dashSpeed * sf * dt;
      dashParticleTimer -= dt;
      if (dashParticleTimer <= 0) {
        dashParticleTimer = 0.14;
        spawnParticles(speciesParticleKind(), 1);
      }
      if (Math.abs(dx) <= step) {
        state.x = state.targetX;
        state.y = groundY;
        pushWindowPos();
        enterIdle(rand(1800, 4200), dx >= 0 ? 1 : 7);
      } else {
        state.x += Math.sign(dx) * step;
        state.y = groundY;
        pushWindowPos();
      }
      break;
    }

    case 'fly': {
      const dx = state.targetX - state.x;
      const dy = state.targetY - state.y;
      const dist = Math.hypot(dx, dy);
      const step = state.flightSpeed * dt;

      if (dist <= step) {
        state.x = state.targetX;
        state.y = state.targetY;
        pushWindowPos();

        if (state.waypoints.length > 0) {
          const next = state.waypoints.shift();
          state.targetX = next.x;
          state.targetY = next.y;
          const dir = vectorToDir(state.targetX - state.x, state.targetY - state.y);
          setRoleAnim('fly', { dir, loop: true, speedMult: 1.15 });
        } else if (Math.random() < 0.5) {
          startHover(rand(1500, 3000));
        } else {
          startGlideDown();
        }
      } else {
        state.x += (dx / dist) * step;
        state.y += (dy / dist) * step;
        const dir = vectorToDir(dx, dy);
        if (anim.dir !== dir) anim.dir = dir;
        pushWindowPos();
      }
      break;
    }

    case 'glide_down': {
      const dx = state.targetX - state.x;
      const dy = state.targetY - state.y;
      const dist = Math.hypot(dx, dy);
      const step = 175 * sf * dt;
      if (dist <= step) {
        state.x = state.targetX;
        state.y = groundY;
        pushWindowPos();
        playSound('land');
        const cb = state.onLandCallback;
        state.onLandCallback = null;
        if (cb) cb();
        else enterIdle(rand(2200, 5000), 0);
      } else {
        state.x += (dx / dist) * step;
        state.y += (dy / dist) * step;
        const dir = vectorToDir(dx, dy);
        if (anim.dir !== dir) anim.dir = dir;
        pushWindowPos();
      }
      break;
    }

    case 'fall': {
      state.vy += 1200 * sf * dt;
      state.y += state.vy * dt;
      if (state.y >= groundY) {
        state.y = groundY;
        state.vy = 0;
        pushWindowPos(true);
        playSound('land');
        const cb = state.onLandCallback;
        state.onLandCallback = null;
        if (cb) cb();
        else enterIdle(rand(1800, 4000), 0);
      } else {
        pushWindowPos();
      }
      break;
    }

    case 'hover': {
      if (now >= state.modeUntil) chooseNextAction();
      break;
    }

    case 'sleep': {
      zzzCooldown -= dt;
      if (zzzCooldown <= 0) {
        zzzCooldown = 1.35;
        spawnParticles('zzz', 1);
      }
      if (now >= state.modeUntil) wakeUp(false);
      break;
    }

    case 'idle': {
      if (state.cursor) {
        const ay = getAnchorY();
        const centerX = state.x + ANCHOR_X * sf;
        const centerY = state.y + ay * sf;
        const dx = state.cursor.x - centerX;
        const dy = state.cursor.y - centerY;
        if (Math.hypot(dx, dy) < 260 * sf) {
          anim.dir = vectorToDir(dx, dy);
        }
      }
      if (now >= state.modeUntil) chooseNextAction();
      break;
    }

    default:
      break;
  }
}

/* ---------------- Rendering ---------------- */

function drawSpriteFrame(targetCtx, sheet, col, row, scale, anchorY, bobY, sleepOffsetY) {
  const fw = sheet.frameWidth;
  const fh = sheet.frameHeight;
  const drawW = fw * scale;
  const drawH = fh * scale;
  const dx = Math.round(ANCHOR_X - drawW / 2);
  const dy = Math.round(anchorY - drawH / 2 + bobY + sleepOffsetY);
  targetCtx.drawImage(sheet.img, col * fw, row * fh, fw, fh, dx, dy, drawW, drawH);
}

function drawWhiteSilhouette(sheet, col, row, scale, anchorY, alpha) {
  flashCtx.clearRect(0, 0, WIN_SIZE, WIN_SIZE);
  flashCtx.imageSmoothingEnabled = false;
  flashCtx.globalCompositeOperation = 'source-over';
  drawSpriteFrame(flashCtx, sheet, col, row, scale, anchorY, 0, 0);
  flashCtx.globalCompositeOperation = 'source-in';
  flashCtx.fillStyle = '#ffffff';
  flashCtx.fillRect(0, 0, WIN_SIZE, WIN_SIZE);
  flashCtx.globalCompositeOperation = 'source-over';

  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.drawImage(flashCanvas, 0, 0);
  ctx.restore();
}

function render(dt) {
  ctx.clearRect(0, 0, WIN_SIZE, WIN_SIZE);
  ctx.imageSmoothingEnabled = false;

  const scale = state.pixelScale;
  const anchorY = getAnchorY();
  const groundY = getGroundY();
  const altitude = state.desktop
    ? Math.max(0, (groundY - state.y) / (state.desktop.scale_factor || 1))
    : 0;

  // Soft grounded shadow underneath feet
  if (state.mode !== 'grabbed') {
    const shadowFade = clamp(1 - altitude / 240, 0.12, 1);
    const shadowScale = clamp(1 - altitude / 350, 0.45, 1);
    const sw = Math.round(22 * scale * shadowScale);
    const sh = Math.round(5.5 * scale * shadowScale);
    const sy = anchorY + Math.round(16 * scale);

    ctx.save();
    ctx.globalAlpha = 0.28 * shadowFade;
    ctx.fillStyle = '#14121c';
    ctx.beginPath();
    ctx.ellipse(ANCHOR_X, sy, sw / 2, sh / 2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Retro evolution morphing flash effect!
  if (state.mode === 'evolving' && state.evo) {
    const t = state.evo.elapsed / state.evo.duration; // 0..1
    // Frequency ramps up dramatically as evolution nears completion
    const freq = 4 + t * 24;
    const showNext = Math.sin(state.evo.elapsed * freq * Math.PI) > 0;
    const activeId = t > 0.88 ? state.evo.toId : showNext ? state.evo.toId : state.evo.fromId;
    const sheets = loadedSpecies[activeId];
    const spec = catalog.pokemon[activeId];
    const sheet = sheets?.[spec.roles.idle] || sheets?.[spec.roles.walk];

    if (sheet) {
      // Glowing aura behind evolving Pokémon
      ctx.save();
      const pulse = 0.22 + 0.18 * Math.sin(state.evo.elapsed * 18);
      ctx.globalAlpha = pulse;
      ctx.fillStyle = '#fff9c4';
      ctx.beginPath();
      ctx.arc(ANCHOR_X, anchorY, 24 * scale * (0.9 + t * 0.35), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      drawSpriteFrame(ctx, sheet, 0, 0, scale, anchorY, 0, 0);
      const whiteAlpha = t > 0.85 ? (1 - t) * 6.5 : 0.45 + 0.55 * Math.abs(Math.sin(state.evo.elapsed * freq * Math.PI * 0.5));
      drawWhiteSilhouette(sheet, 0, 0, scale, anchorY, whiteAlpha);
    }

    updateAndDrawParticles(dt);
    return;
  }

  const sheets = loadedSpecies[state.pokemonId];
  const sheet = sheets?.[anim.name];
  if (!sheet) return;

  const row = Math.min(anim.dir, sheet.rows - 1);
  const col = Math.min(anim.frame, sheet.cols - 1);

  state.bobPhase += dt * 5.2;
  const isAirborne = state.mode === 'fly' || state.mode === 'hover' || state.mode === 'glide_down';
  const bobY = isAirborne ? Math.round(Math.sin(state.bobPhase) * 4) : 0;
  const sleepOffsetY = anim.name === 'Sleep' || anim.name === 'EventSleep' ? Math.round(5 * scale) : 0;

  drawSpriteFrame(ctx, sheet, col, row, scale, anchorY, bobY, sleepOffsetY);
  updateAndDrawParticles(dt);
}

/* ---------------- Pointer & Menu Interactions ---------------- */

let pointerDown = null;
let clickCount = 0;
let clickTimer = null;

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || state.mode === 'evolving') return;
  e.preventDefault();
  canvas.setPointerCapture(e.pointerId);
  pointerDown = {
    clientX: e.clientX,
    clientY: e.clientY,
    screenX: e.screenX,
    screenY: e.screenY,
    dragging: false,
  };
});

canvas.addEventListener('pointermove', (e) => {
  if (!pointerDown || pointerDown.dragging) return;
  const moved = Math.hypot(e.screenX - pointerDown.screenX, e.screenY - pointerDown.screenY);
  if (moved >= 5) {
    pointerDown.dragging = true;
    canvas.classList.add('grabbing');
    state.mode = 'grabbed';
    state.waypoints = [];
    setRoleAnim('grab', { dir: 0, loop: true, speedMult: 1.0 });
    playSound('grab');
    invoke('set_sleeping_state', { sleeping: false }).catch(() => {});
    invoke('start_drag', { offsetX: pointerDown.clientX, offsetY: pointerDown.clientY }).catch(() => {});
  }
});

async function releaseDrag() {
  if (!pointerDown) return;
  const wasDragging = pointerDown.dragging;
  pointerDown = null;
  canvas.classList.remove('grabbing');

  if (!wasDragging) {
    if (state.mode === 'sleep') {
      wakeUp(true);
      return;
    }

    // Grant gentle petting EXP if evolution mode is enabled
    const now = performance.now();
    if (state.evolutionMode && now - state.lastPetXpAt > 1600) {
      state.lastPetXpAt = now;
      gainXp(6, '💖');
    }

    const groundY = getGroundY();
    const phrases = currentSpecies()?.phrases || ['¡Hola!', '✨'];
    clickCount += 1;
    clearTimeout(clickTimer);
    if (clickCount >= 2) {
      clickCount = 0;
      if (canCurrentFly()) {
        say(pick(['¡A volar! ✨', '¡Despegando!', '¡Wiii!']), 1600);
        startFlight(2);
      } else {
        say(pick(['¡Allá voy! ⚡', '¡A correr!', '¡Wiii!']), 1500);
        startDash();
      }
    } else {
      clickTimer = setTimeout(() => {
        clickCount = 0;
        if (canCurrentFly() && Math.abs(state.y - groundY) > 20) {
          say(pick(phrases), 1400);
          spawnParticles('heart', 3);
          playSound('chirp');
          startHover(1800);
        } else if (Math.random() < 0.5) {
          say(pick(phrases), 1500);
          startHop();
        } else {
          say(pick(phrases), 1500);
          startSpin();
        }
      }, 210);
    }
    return;
  }

  const [nx, ny] = await invoke('end_drag');
  state.x = nx;
  state.y = ny;
  state.lastWinSyncX = nx;
  state.lastWinSyncY = ny;

  try {
    state.desktop = await invoke('get_desktop_info');
  } catch {
    // keep existing bounds
  }

  const groundY = getGroundY();
  if (state.y < groundY - 24) {
    say(pick(['¡Wiii!', '¡Qué alto!', '✨']), 1400);
    if (canCurrentFly()) startGlideDown();
    else startFall();
  } else {
    state.y = groundY;
    pushWindowPos(true);
    playSound('land');
    enterIdle(rand(1800, 3600), 0);
  }
}

canvas.addEventListener('pointerup', releaseDrag);
canvas.addEventListener('pointercancel', releaseDrag);

canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  invoke('open_context_menu').catch(() => {});
});

/* ---------------- Tauri Menu Command Listener ---------------- */

async function setupListeners() {
  await listen('pet:command', async (event) => {
    const { action, value } = event.payload || {};
    switch (action) {
      case 'select_pokemon':
        if (typeof value === 'string') await selectPokemon(value);
        break;
      case 'fly':
        state.followCursor = false;
        say('¡A volar! ✨', 1400);
        startFlight(2);
        break;
      case 'dash':
        state.followCursor = false;
        say('¡A correr! ⚡', 1400);
        startDash();
        break;
      case 'walk':
        state.followCursor = false;
        startWalk();
        break;
      case 'sleep':
        state.followCursor = false;
        say('Buenas noches...', 1500);
        startSleep(Infinity, true);
        break;
      case 'wake':
        wakeUp(true);
        break;
      case 'spin':
        startSpin();
        break;
      case 'feed':
        startFeed();
        break;
      case 'evolve':
        startEvolution();
        break;
      case 'desktop_only':
        state.desktopOnly = Boolean(value);
        say(state.desktopOnly ? 'Solo en escritorio 🖥️' : 'Siempre encima ✨', 1600);
        break;
      case 'autostart':
        say(value ? '¡Arrancaré al encender! 💻' : 'Inicio automático desactivado', 1600);
        break;
      case 'evolution_mode':
        state.evolutionMode = Boolean(value);
        if (state.evolutionMode) {
          const sp = currentSpecies();
          if (sp?.evolvesTo) {
            say(`¡Cuídame para evolucionar! ✨`, 2000);
            showXpToast(`Cariño: ${state.xp}/${sp.evolveXp}`, 2400);
          } else {
            say('Modo evolución activado ✨', 1600);
          }
        } else {
          say('Modo libre ✨', 1500);
        }
        break;
      case 'follow':
        state.followCursor = Boolean(value);
        if (state.followCursor) {
          say('¡Te sigo!', 1500);
          playSound('chirp');
        } else {
          say('¡A mi aire!', 1400);
          enterIdle(1500, 0);
        }
        break;
      case 'sound':
        soundEnabled = Boolean(value);
        if (soundEnabled) playSound('chirp');
        break;
      case 'scale':
        state.pixelScale = clamp(Number(value) || 3, 2, 4);
        syncHitbox();
        if (['idle', 'walk', 'dash', 'sleep'].includes(state.mode)) {
          state.y = getGroundY();
          pushWindowPos(true);
        }
        break;
      default:
        break;
    }
  });
}

/* ---------------- Main Loop & Bootstrap ---------------- */

async function start() {
  const res = await fetch('sprites/catalog.json');
  catalog = await res.json();

  await setupListeners();

  const info = await invoke('pet_ready');
  state.desktop = info;
  state.pokemonId = info.prefs?.pokemon_id || '0149';
  state.pixelScale = info.prefs?.pixel_scale || 3;
  state.followCursor = Boolean(info.prefs?.follow_cursor);
  state.desktopOnly = Boolean(info.prefs?.desktop_only);
  state.evolutionMode = Boolean(info.prefs?.evolution_mode);
  state.xp = Number(info.prefs?.xp || 0);
  soundEnabled = info.prefs?.sound_enabled !== false;

  await ensureSpeciesLoaded(state.pokemonId);

  state.x = info.win_x;
  state.y = getGroundY();
  pushWindowPos(true);
  syncHitbox();

  enterIdle(2200, 0);
  setTimeout(() => {
    const sp = currentSpecies();
    say(pick(sp?.phrases || ['¡Hola! ✨']), 2000);
    spawnParticles(speciesParticleKind(), 5);
  }, 600);

  // Passive gentle companionship EXP in evolution mode (+2 EXP every 90s while awake)
  setInterval(() => {
    if (state.evolutionMode && state.mode !== 'evolving' && state.mode !== 'sleep') {
      const sp = currentSpecies();
      if (sp?.evolvesTo && state.xp < sp.evolveXp) {
        gainXp(2);
      }
    }
  }, 90000);

  // Cursor polling for head-turning & follow-cursor
  setInterval(async () => {
    if (state.mode === 'grabbed') return;
    try {
      const snap = await invoke('get_cursor_pos');
      if (snap) state.cursor = snap;
    } catch {
      // ignore
    }
  }, 85);

  // Refresh monitor work area periodically
  setInterval(async () => {
    if (state.mode === 'grabbed') return;
    try {
      state.desktop = await invoke('get_desktop_info');
    } catch {
      // ignore
    }
  }, 5000);

  let last = performance.now();
  function tick(now) {
    const dtMs = Math.min(50, now - last);
    const dt = dtMs / 1000;
    last = now;

    advanceAnim(dtMs);
    updateBehavior(dt, now);
    render(dt);

    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

start().catch((err) => {
  console.error('Failed to start PokeWidget:', err);
});
