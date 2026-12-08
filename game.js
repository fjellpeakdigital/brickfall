'use strict';
/* =============================================================
   Brickfall — a ball-shooter brick game.

   No ads. No analytics. No network calls of any kind.
   The only thing that leaves this file is localStorage, on device.
   ============================================================= */
(() => {

/* ---------------------------------------------------------- config */

const COLS = 7;          // playfield width in cells
const ROWS = 9;          // playfield height in cells
const START_BALLS = 25;  // how many you open the game with
const MAX_BALLS = 200;
const TURN_TIMEOUT = 13; // seconds before balls are nudged home
const FIRE_GAP = 0.065;  // seconds between balls leaving the launcher

const SAVE_KEY = 'brickfall.save.v1';
const PREF_KEY = 'brickfall.prefs.v1';

const KIND_RECT = 0, KIND_TRI = 1, KIND_BOMB = 2;

/* Triangle corner layouts, in unit-cell coordinates. */
const TRI_VERTS = [
  [[0, 0], [1, 0], [0, 1]],
  [[0, 0], [1, 0], [1, 1]],
  [[1, 0], [1, 1], [0, 1]],
  [[0, 0], [0, 1], [1, 1]],
];

/* ---------------------------------------------------------- helpers */

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const rnd = (a, b) => a + Math.random() * (b - a);
const ri = (a, b) => Math.floor(a + Math.random() * (b - a + 1));
const chance = (p) => Math.random() < p;
const easeOut = (t) => 1 - Math.pow(1 - t, 3);

function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
}
function load(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch (_) { return null; }
}

/* ---------------------------------------------------------- state */

const canvas = $('#game');
const ctx = canvas.getContext('2d', { alpha: false });

let W = 0, H = 0;
let cell = 40, fx = 0, fy = 0, fw = 0, fh = 0, floorY = 0, launchY = 0;
let R = 5, SPEED = 800;

let bricks = [];
let pickups = [];
let balls = [];
let fxs = [];

let level = 1;
let best = 1;
let bestAtRunStart = 1;  // so the end screen can tell you actually beat it
let ballCount = 1;
let gained = 0;             // balls picked up this turn
let phase = 'aim';          // aim | fire | settle | over
let launchX = null;
let launchT = null;   // restored launcher position, as a fraction of field width
let nextLaunchX = null;
let toFire = 0;
let fireTimer = 0;
let turnTime = 0;
let rowAnim = 0;            // 0..1, bricks slide down at turn end
let settleT = 0;

let aiming = false;
let aimDir = null;
let pointer = { x: 0, y: 0 };

let speedMult = 1;
let soundOn = true;
let theme = 'dark';
let cellMap = new Map();

/* ---------------------------------------------------------- audio */

let actx = null;

function audio() {
  if (!actx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    actx = new AC();
  }
  if (actx.state === 'suspended') actx.resume();
  return actx;
}

function tone(freq, dur, type, vol, delay) {
  if (!soundOn) return;
  const a = audio();
  if (!a) return;
  const t0 = a.currentTime + (delay || 0);
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = type || 'sine';
  osc.frequency.setValueAtTime(freq, t0);
  gain.gain.setValueAtTime(0, t0);
  gain.gain.linearRampToValueAtTime(vol, t0 + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain).connect(a.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

let lastBounce = 0;
function sfxBounce() {
  const now = performance.now();
  if (now - lastBounce < 35) return;
  lastBounce = now;
  tone(rnd(420, 560), 0.045, 'triangle', 0.045);
}
function sfxBreak() { tone(rnd(180, 240), 0.11, 'square', 0.05); }
function sfxPickup() { tone(880, 0.07, 'sine', 0.08); tone(1320, 0.09, 'sine', 0.06, 0.05); }
function sfxBomb() { tone(90, 0.28, 'sawtooth', 0.09); }
function sfxOver() {
  [440, 350, 262, 196].forEach((f, i) => tone(f, 0.3, 'triangle', 0.08, i * 0.13));
}

let lastBuzz = 0;
function buzz(ms) {
  const now = performance.now();
  if (now - lastBuzz < 60) return;
  lastBuzz = now;
  if (navigator.vibrate) { try { navigator.vibrate(ms); } catch (_) {} }
}

/* ---------------------------------------------------------- layout */

function fit() {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  W = rect.width; H = rect.height;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  layout();
}

function layout() {
  // Remember where the launcher sat as a fraction of the field, so a resize
  // or a restored game does not slam it against a wall.
  const prevT = (fw > 0 && launchX !== null) ? (launchX - fx) / fw : null;

  const PAD = 10;
  cell = Math.min((W - PAD * 2) / COLS, (H - PAD * 2) / (ROWS + 1.6));
  fw = cell * COLS;
  fh = cell * ROWS;
  fx = (W - fw) / 2;
  // Centre the board plus its launch strip in whatever height is left over.
  fy = PAD + Math.max(0, (H - PAD * 2 - fh - cell * 1.6) * 0.45);
  floorY = fy + fh;
  launchY = floorY - R;   // centre of a ball resting on the floor line
  R = Math.max(3, cell * 0.115);
  SPEED = cell * 14;

  const t = launchT !== null ? launchT : (prevT !== null ? prevT : 0.5);
  launchT = null;
  launchX = clamp(fx + t * fw, fx + R, fx + fw - R);

  ballSprite = null;
  gradCache.clear();
}

/* ---------------------------------------------------------- geometry */

function rectHit(cx, cy, rad, rx, ry, rw, rh) {
  const qx = clamp(cx, rx, rx + rw);
  const qy = clamp(cy, ry, ry + rh);
  let nx = cx - qx, ny = cy - qy;
  const d = Math.hypot(nx, ny);
  if (d < 1e-7) {
    // Centre is inside the rect: push out through the nearest face.
    const l = cx - rx, r = rx + rw - cx, t = cy - ry, b = ry + rh - cy;
    const m = Math.min(l, r, t, b);
    if (m === l) return { nx: -1, ny: 0, pen: l + rad };
    if (m === r) return { nx: 1, ny: 0, pen: r + rad };
    if (m === t) return { nx: 0, ny: -1, pen: t + rad };
    return { nx: 0, ny: 1, pen: b + rad };
  }
  if (d >= rad) return null;
  return { nx: nx / d, ny: ny / d, pen: rad - d };
}

function segHit(cx, cy, rad, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((cx - ax) * dx + (cy - ay) * dy) / l2 : 0;
  t = clamp(t, 0, 1);
  const px = ax + dx * t, py = ay + dy * t;
  let nx = cx - px, ny = cy - py;
  const d = Math.hypot(nx, ny);
  if (d >= rad) return null;
  if (d < 1e-7) {
    const l = Math.hypot(dx, dy) || 1;
    return { nx: -dy / l, ny: dx / l, pen: rad };
  }
  return { nx: nx / d, ny: ny / d, pen: rad - d };
}

function triPoints(b) {
  const ox = fx + b.c * cell;
  const oy = fy + (b.r - rowAnim) * cell;
  return TRI_VERTS[b.ori].map(([ux, uy]) => [ox + ux * cell, oy + uy * cell]);
}

function pointInTri(px, py, p) {
  const sign = (ax, ay, bx, by, cx2, cy2) =>
    (ax - cx2) * (by - cy2) - (bx - cx2) * (ay - cy2);
  const d1 = sign(px, py, p[0][0], p[0][1], p[1][0], p[1][1]);
  const d2 = sign(px, py, p[1][0], p[1][1], p[2][0], p[2][1]);
  const d3 = sign(px, py, p[2][0], p[2][1], p[0][0], p[0][1]);
  const neg = (d1 < 0) || (d2 < 0) || (d3 < 0);
  const pos = (d1 > 0) || (d2 > 0) || (d3 > 0);
  return !(neg && pos);
}

function triHit(cx, cy, rad, b) {
  const p = triPoints(b);
  let bestHit = null;
  for (let i = 0; i < 3; i++) {
    const a = p[i], c = p[(i + 1) % 3];
    const h = segHit(cx, cy, rad, a[0], a[1], c[0], c[1]);
    if (h && (!bestHit || h.pen > bestHit.pen)) bestHit = h;
  }
  if (bestHit && pointInTri(cx, cy, p)) {
    bestHit.nx = -bestHit.nx;
    bestHit.ny = -bestHit.ny;
    bestHit.pen = rad + bestHit.pen;
  }
  return bestHit;
}

function brickHit(ball, b) {
  if (b.kind === KIND_TRI) return triHit(ball.x, ball.y, R, b);
  return rectHit(ball.x, ball.y, R,
    fx + b.c * cell, fy + (b.r - rowAnim) * cell, cell, cell);
}

/* ---------------------------------------------------------- board */

function key(c, r) { return r * COLS + c; }

function reindex() {
  cellMap.clear();
  for (const b of bricks) cellMap.set(key(b.c, b.r), b);
}

function spawnRow() {
  const density = clamp(0.34 + level * 0.013, 0.34, 0.72);
  const cols = [];
  for (let c = 0; c < COLS; c++) if (chance(density)) cols.push(c);
  if (cols.length === 0) cols.push(ri(0, COLS - 1));
  // Always leave a gap so a run down the side stays possible.
  while (cols.length >= COLS) cols.splice(ri(0, cols.length - 1), 1);

  const baseHp = Math.max(1, Math.round(level * 1.6 + 6));
  for (const c of cols) {
    let kind = KIND_RECT;
    if (chance(0.06) && level > 2) kind = KIND_BOMB;
    else if (chance(0.18)) kind = KIND_TRI;

    let hp = ri(Math.max(1, Math.round(baseHp * 0.65)), Math.ceil(baseHp * 1.25));
    if (chance(0.08)) hp = Math.ceil(baseHp * 1.8);
    if (kind === KIND_BOMB) hp = Math.max(1, Math.ceil(baseHp * 0.5));

    bricks.push({
      c, r: 0, hp, kind,
      ori: ri(0, 3),
      flash: 0,
      pop: 1,
    });
  }

  const free = [];
  for (let c = 0; c < COLS; c++) if (!cols.includes(c)) free.push(c);
  let drops = chance(0.85) ? 1 : 0;
  if (level > 5 && free.length > 1 && chance(0.22)) drops = 2;
  for (let d = 0; d < drops && free.length; d++) {
    pickups.push({ c: free.splice(ri(0, free.length - 1), 1)[0], r: 0, pop: 1 });
  }
  reindex();
}

function newGame() {
  bricks = [];
  pickups = [];
  balls = [];
  fxs = [];
  level = 1;
  bestAtRunStart = best;
  ballCount = START_BALLS;
  gained = 0;
  phase = 'aim';
  launchX = fx + fw / 2;
  nextLaunchX = null;
  rowAnim = 0;
  spawnRow();
  save();
  paintHud();
}

/* ---------------------------------------------------------- damage */

function damage(b, amount) {
  b.hp -= amount;
  b.flash = 1;
  if (b.hp > 0) { sfxBounce(); return; }
  destroy(b, true);
}

function destroy(b, chained) {
  const i = bricks.indexOf(b);
  if (i < 0) return;
  bricks.splice(i, 1);
  burst(fx + (b.c + 0.5) * cell, fy + (b.r - rowAnim + 0.5) * cell, brickColor(b), b.kind === KIND_BOMB ? 22 : 10);
  if (b.kind === KIND_BOMB) {
    sfxBomb();
    buzz(28);
    shockwave(fx + (b.c + 0.5) * cell, fy + (b.r - rowAnim + 0.5) * cell);
    shakeAmt = Math.min(shakeAmt + cell * 0.22, cell * 0.45);
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const n = cellMap.get(key(b.c + dc, b.r + dr));
        if (n && bricks.includes(n)) {
          if (n.kind === KIND_BOMB) destroy(n, true);
          else { n.hp = 0; n.flash = 1; destroy(n, true); }
        }
      }
    }
  } else if (chained) {
    sfxBreak();
    buzz(10);
  }
  reindex();
}

/* ---------------------------------------------------------- effects */

function burst(x, y, color, n) {
  for (let i = 0; i < n; i++) {
    const a = rnd(0, Math.PI * 2);
    const s = rnd(0.5, 2.6) * cell;
    fxs.push({
      type: 'p', x, y, color,
      vx: Math.cos(a) * s, vy: Math.sin(a) * s - cell * 0.6,
      size: rnd(cell * 0.07, cell * 0.17),
      spin: rnd(-9, 9),
      t: 0, dur: rnd(0.35, 0.7),
    });
  }
}

function shockwave(x, y) {
  fxs.push({ type: 'w', x, y, t: 0, dur: 0.42 });
}

function floatText(x, y, text, color) {
  fxs.push({ type: 't', x, y, text, color, t: 0, dur: 0.85 });
}

function stepFx(dt) {
  for (let i = fxs.length - 1; i >= 0; i--) {
    const f = fxs[i];
    f.t += dt;
    if (f.type === 'p') {
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.vy += cell * 9 * dt;
    } else if (f.type === 't') {
      f.y -= cell * 0.9 * dt;
    }
    if (f.t >= f.dur) fxs.splice(i, 1);
  }
}

/* ---------------------------------------------------------- physics */

function normaliseVelocity(b) {
  const MIN_SIN = 0.17;   // stops balls from grinding along horizontally
  let vx = b.vx, vy = b.vy;
  const l = Math.hypot(vx, vy) || 1;
  vx /= l; vy /= l;
  if (Math.abs(vy) < MIN_SIN) {
    const sgn = vy >= 0 ? 1 : -1;
    vy = MIN_SIN * sgn;
    vx = Math.sqrt(Math.max(0, 1 - vy * vy)) * (vx >= 0 ? 1 : -1);
  }
  b.vx = vx * SPEED;
  b.vy = vy * SPEED;
}

function reflect(b, nx, ny) {
  const dot = b.vx * nx + b.vy * ny;
  if (dot < 0) {
    b.vx -= 2 * dot * nx;
    b.vy -= 2 * dot * ny;
  }
  normaliseVelocity(b);
}

function moveBall(b, dt) {
  b.x += b.vx * dt;
  b.y += b.vy * dt;
  if (b.cool > 0) b.cool -= dt;

  // Walls
  if (b.x - R < fx) { b.x = fx + R; b.vx = Math.abs(b.vx); sfxBounce(); }
  else if (b.x + R > fx + fw) { b.x = fx + fw - R; b.vx = -Math.abs(b.vx); sfxBounce(); }
  if (b.y - R < fy) { b.y = fy + R; b.vy = Math.abs(b.vy); sfxBounce(); }

  // Floor — only a ball on its way down comes home.
  if (b.vy > 0 && b.y + R >= floorY) {
    b.y = floorY - R;
    b.vx = 0; b.vy = 0;
    b.landed = true;
    if (nextLaunchX === null) nextLaunchX = clamp(b.x, fx + R, fx + fw - R);
    return;
  }

  // Bricks — only the 3x3 cell neighbourhood matters.
  const cc = Math.floor((b.x - fx) / cell);
  const cr = Math.floor((b.y - fy) / cell + rowAnim);
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      const br = cellMap.get(key(cc + dc, cr + dr));
      if (!br || br === b.lastHit && b.cool > 0) continue;
      const h = brickHit(b, br);
      if (!h) continue;
      b.x += h.nx * h.pen;
      b.y += h.ny * h.pen;
      reflect(b, h.nx, h.ny);
      b.lastHit = br;
      b.cool = 0.016;
      damage(br, 1);
      return;
    }
  }

  // Pickups
  for (let i = pickups.length - 1; i >= 0; i--) {
    const p = pickups[i];
    const px = fx + (p.c + 0.5) * cell;
    const py = fy + (p.r - rowAnim + 0.5) * cell;
    if (Math.hypot(b.x - px, b.y - py) < R + cell * 0.21) {
      pickups.splice(i, 1);
      gained++;
      sfxPickup();
      floatText(px, py, '+1', '#ffd34d');
      burst(px, py, '#ffd34d', 7);
    }
  }
}

function stepBalls(dt) {
  const dist = SPEED * dt;
  const sub = clamp(Math.ceil(dist / (R * 0.5)), 1, 40);
  const h = dt / sub;
  for (let s = 0; s < sub; s++) {
    for (const b of balls) {
      if (b.landed || b.waiting) continue;
      moveBall(b, h);
    }
  }
}

/* ---------------------------------------------------------- turn loop */

function aimVector(px, py) {
  let dx = px - launchX;
  let dy = py - launchY;
  const l = Math.hypot(dx, dy);
  if (l < 1e-4) return null;
  dx /= l; dy /= l;
  if (dy > -0.12) {                    // clamp to a sane upward cone
    dy = -0.12;
    dx = Math.sqrt(Math.max(0, 1 - dy * dy)) * (dx >= 0 ? 1 : -1);
  }
  return { x: dx, y: dy };
}

function fire() {
  if (!aimDir || phase !== 'aim') return;
  phase = 'fire';
  toFire = ballCount;
  fireTimer = 0;
  turnTime = 0;
  gained = 0;
  nextLaunchX = null;
  balls = [];
  audio();
}

function updateFire(dt) {
  turnTime += dt;
  if (toFire > 0) {
    fireTimer -= dt;
    while (toFire > 0 && fireTimer <= 0) {
      fireTimer += FIRE_GAP;
      balls.push({
        x: launchX, y: launchY,
        vx: aimDir.x * SPEED, vy: aimDir.y * SPEED,
        landed: false, cool: 0, lastHit: null,
        trail: [],
      });
      toFire--;
      tone(rnd(620, 700), 0.03, 'square', 0.03);
    }
  }

  // Past the timeout, pull stragglers toward the floor.
  if (turnTime > TURN_TIMEOUT) {
    const pull = (turnTime - TURN_TIMEOUT) * 0.22;
    for (const b of balls) {
      if (b.landed) continue;
      b.vy += SPEED * pull * dt;
      normaliseVelocity(b);
    }
  }

  stepBalls(dt);

  for (const b of balls) {
    if (b.landed) continue;
    b.trail.push(b.x, b.y);
    if (b.trail.length > 8) b.trail.splice(0, 2);
  }

  if (toFire === 0 && balls.length && balls.every((b) => b.landed)) {
    phase = 'settle';
    settleT = 0;
  }
}

function updateSettle(dt) {
  settleT += dt * 4.5;
  const t = easeOut(clamp(settleT, 0, 1));
  for (const b of balls) {
    b.x = b.x + (nextLaunchX - b.x) * t * 0.5;
  }
  if (settleT >= 1) endTurn();
}

function endTurn() {
  launchX = nextLaunchX !== null ? nextLaunchX : launchX;
  balls = [];
  ballCount = Math.min(MAX_BALLS, ballCount + gained);
  gained = 0;

  // A brick already sitting on the bottom row cannot be pushed any further.
  if (bricks.some((b) => b.r >= ROWS - 1)) {
    gameOver();
    return;
  }

  for (const b of bricks) b.r++;
  for (let i = pickups.length - 1; i >= 0; i--) {
    pickups[i].r++;
    if (pickups[i].r > ROWS - 1) pickups.splice(i, 1);
  }
  level++;
  rowAnim = 1;
  spawnRow();
  phase = 'aim';
  aimDir = null;
  if (level > best) { best = level; store(PREF_KEY, prefs()); }
  paintHud();
  save();
}

function gameOver() {
  phase = 'over';
  sfxOver();
  buzz([40, 60, 120]);
  const record = level > bestAtRunStart;
  if (level > best) best = level;
  store(PREF_KEY, prefs());
  try { localStorage.removeItem(SAVE_KEY); } catch (_) {}
  paintHud();
  showModal('tpl-gameover', (root) => {
    root.querySelector('#go-score').textContent = level;
    root.querySelector('#go-best').textContent = best;
    if (record) root.querySelector('#go-record').classList.remove('hidden');
  });
}

/* ---------------------------------------------------------- drawing */

let C = {};                       // resolved theme colours
let gradCache = new Map();        // brick gradients, keyed by colour + size
let ballSprite = null;            // pre-rendered ball, glow and all
let ballSpriteHalf = 0;
let shakeAmt = 0, shakeX = 0, shakeY = 0;

function dark() { return theme === 'dark'; }

function refreshColors() {
  const s = getComputedStyle(document.documentElement);
  const get = (n) => s.getPropertyValue(n).trim();
  C = {
    bg: get('--bg'), bgTop: get('--bg-top'), bg2: get('--bg2'), panel: get('--panel'),
    cell: get('--cell'), text: get('--text'), muted: get('--muted'),
    accent: get('--accent'),
  };
  gradCache.clear();
  ballSprite = null;
}

/* Brick colour ramp: cool and calm when weak, hot when tough. */
function brickColor(b) {
  if (b.kind === KIND_BOMB) return 'hsl(348 90% 62%)';
  const t = clamp(b.hp / (level * 2.4 + 10), 0, 1);
  const hue = Math.round(172 - t * 172);
  const sat = Math.round(64 + t * 18);
  const lig = Math.round(dark() ? 57 - t * 6 : 50 - t * 3);
  return `hsl(${hue} ${sat}% ${lig}%)`;
}

function shade(hsl, dl) {
  const m = /hsl\((\d+) (\d+)% (\d+)%\)/.exec(hsl);
  if (!m) return hsl;
  return `hsl(${m[1]} ${m[2]}% ${clamp(+m[3] + dl, 4, 96)}%)`;
}

function brickGradient(color, size) {
  const k = color + '|' + Math.round(size);
  let g = gradCache.get(k);
  if (!g) {
    g = ctx.createLinearGradient(0, 0, 0, size);
    g.addColorStop(0, shade(color, 12));
    g.addColorStop(0.55, color);
    g.addColorStop(1, shade(color, -9));
    gradCache.set(k, g);
  }
  return g;
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/* Path for one brick, in brick-local coordinates, optionally pushed down by dy. */
function brickPath(b, dy) {
  const pad = cell * 0.05;
  if (b.kind === KIND_TRI) {
    const v = TRI_VERTS[b.ori];
    const cxu = (v[0][0] + v[1][0] + v[2][0]) / 3;
    const cyu = (v[0][1] + v[1][1] + v[2][1]) / 3;
    const k = 0.92;
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      const px = (cxu + (v[i][0] - cxu) * k) * cell;
      const py = (cyu + (v[i][1] - cyu) * k) * cell + dy;
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    }
    ctx.closePath();
  } else {
    roundRect(pad, pad + dy, cell - pad * 2, cell - pad * 2, cell * 0.2);
  }
}

function drawBrick(b) {
  const x = fx + b.c * cell;
  const y = fy + (b.r - rowAnim) * cell;
  if (y > floorY + cell || y < fy - cell * 2) return;

  const col = brickColor(b);
  const pop = b.pop > 0 ? 1 + b.pop * 0.15 : 1;
  const lift = cell * 0.055;

  ctx.save();
  ctx.translate(x + cell / 2, y + cell / 2);
  if (pop !== 1) ctx.scale(pop, pop);
  ctx.translate(-cell / 2, -cell / 2);

  // The brick's "thickness" — a darker copy peeking out below the face.
  ctx.fillStyle = shade(col, dark() ? -20 : -16);
  brickPath(b, lift);
  ctx.fill();

  // Face
  ctx.fillStyle = brickGradient(col, cell);
  brickPath(b, 0);
  ctx.fill();

  // Glossy top edge, clipped to the brick shape
  ctx.save();
  ctx.clip();
  ctx.globalAlpha = b.kind === KIND_TRI ? 0.14 : 0.2;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cell, cell * 0.34);
  ctx.restore();

  // Hit flash
  if (b.flash > 0) {
    ctx.globalAlpha = b.flash * 0.55;
    ctx.fillStyle = '#ffffff';
    brickPath(b, 0);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // Label
  let tx = cell / 2, ty = cell / 2;
  if (b.kind === KIND_TRI) {
    const v = TRI_VERTS[b.ori];
    tx = ((v[0][0] + v[1][0] + v[2][0]) / 3) * cell;
    ty = ((v[0][1] + v[1][1] + v[2][1]) / 3) * cell;
  }

  if (b.kind === KIND_BOMB) {
    ctx.fillStyle = 'rgba(255,255,255,0.96)';
    ctx.beginPath();
    ctx.arc(tx, ty + cell * 0.03, cell * 0.16, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.96)';
    ctx.lineWidth = cell * 0.05;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(tx + cell * 0.1, ty - cell * 0.09);
    ctx.quadraticCurveTo(tx + cell * 0.2, ty - cell * 0.2, tx + cell * 0.16, ty - cell * 0.27);
    ctx.stroke();
    // fuse spark
    const sp = 0.6 + Math.sin(performance.now() / 90) * 0.4;
    ctx.fillStyle = `rgba(255,214,77,${sp})`;
    ctx.beginPath();
    ctx.arc(tx + cell * 0.16, ty - cell * 0.3, cell * 0.055, 0, Math.PI * 2);
    ctx.fill();
  } else {
    const fs = Math.round(cell * (b.hp > 99 ? 0.26 : 0.33));
    ctx.font = `800 ${fs}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillText(String(b.hp), tx, ty + cell * 0.035);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(String(b.hp), tx, ty + cell * 0.012);
  }

  ctx.restore();
}

function drawPickup(p) {
  const x = fx + (p.c + 0.5) * cell;
  const y = fy + (p.r - rowAnim + 0.5) * cell;
  if (y > floorY + cell) return;

  const t = performance.now() / 1000;
  const pulse = 1 + Math.sin(t * 2.6) * 0.05;
  const rad = cell * 0.2 * pulse * (p.pop > 0 ? 1 + p.pop * 0.3 : 1);

  ctx.save();
  ctx.translate(x, y);

  // Slowly turning dashed halo
  ctx.save();
  ctx.rotate(t * 0.55);
  ctx.globalAlpha = 0.85;
  ctx.strokeStyle = '#ffd34d';
  ctx.lineWidth = Math.max(1.3, cell * 0.038);
  ctx.setLineDash([cell * 0.1, cell * 0.085]);
  ctx.beginPath();
  ctx.arc(0, 0, rad * 1.62, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Coin
  const g = ctx.createRadialGradient(-rad * 0.35, -rad * 0.45, rad * 0.1, 0, 0, rad);
  g.addColorStop(0, '#fff6d2');
  g.addColorStop(0.5, '#ffd34d');
  g.addColorStop(1, '#e09c17');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, rad, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = 'rgba(102,62,0,0.9)';
  ctx.font = `800 ${Math.round(cell * 0.19)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('+1', 0, cell * 0.015);
  ctx.restore();
}

function drawField() {
  const pad = cell * 0.1;
  const r = cell * 0.3;

  // Panel
  ctx.fillStyle = C.bg2;
  roundRect(fx - pad, fy - pad, fw + pad * 2, fh + pad * 2, r);
  ctx.fill();

  // Light falling from the top
  const g = ctx.createLinearGradient(0, fy - pad, 0, floorY);
  g.addColorStop(0, dark() ? 'rgba(255,255,255,0.055)' : 'rgba(255,255,255,0.75)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  roundRect(fx - pad, fy - pad, fw + pad * 2, fh + pad * 2, r);
  ctx.fill();

  ctx.strokeStyle = dark() ? 'rgba(255,255,255,0.07)' : 'rgba(30,40,70,0.09)';
  ctx.lineWidth = 1;
  roundRect(fx - pad, fy - pad, fw + pad * 2, fh + pad * 2, r);
  ctx.stroke();

  // Danger line, which wakes up as bricks close in
  const dangerY = fy + (ROWS - 1) * cell;
  const risk = bricks.some((b) => b.r >= ROWS - 2);
  const pulse = risk ? 0.5 + Math.sin(performance.now() / 260) * 0.35 : 1;
  ctx.save();
  ctx.globalAlpha = risk ? pulse : 0.75;
  ctx.strokeStyle = risk ? '#ff5d6d' : C.cell;
  ctx.lineWidth = Math.max(1, cell * 0.035);
  ctx.setLineDash([cell * 0.22, cell * 0.17]);
  ctx.beginPath();
  ctx.moveTo(fx, dangerY);
  ctx.lineTo(fx + fw, dangerY);
  ctx.stroke();
  ctx.restore();

  // Floor rail
  const fg = ctx.createLinearGradient(fx, 0, fx + fw, 0);
  fg.addColorStop(0, 'rgba(128,128,128,0)');
  fg.addColorStop(0.5, dark() ? 'rgba(255,255,255,0.3)' : 'rgba(40,50,80,0.3)');
  fg.addColorStop(1, 'rgba(128,128,128,0)');
  ctx.fillStyle = fg;
  ctx.fillRect(fx, floorY - cell * 0.018, fw, cell * 0.036);
}

/* Dry-run of a single ball, used for the dotted aim guide. */
function tracePath(dir, maxBounces) {
  const probe = { x: launchX, y: launchY, vx: dir.x * SPEED, vy: dir.y * SPEED, cool: 0, lastHit: null };
  const pts = [{ x: probe.x, y: probe.y }];
  const step = R * 0.5 / SPEED;
  let bounces = 0;
  for (let i = 0; i < 1400 && bounces <= maxBounces; i++) {
    const px = probe.x, py = probe.y;
    probe.x += probe.vx * step;
    probe.y += probe.vy * step;

    let bounced = false;
    if (probe.x - R < fx) { probe.x = fx + R; probe.vx = Math.abs(probe.vx); bounced = true; }
    else if (probe.x + R > fx + fw) { probe.x = fx + fw - R; probe.vx = -Math.abs(probe.vx); bounced = true; }
    if (probe.y - R < fy) { probe.y = fy + R; probe.vy = Math.abs(probe.vy); bounced = true; }
    if (probe.vy > 0 && probe.y + R >= floorY) { pts.push({ x: probe.x, y: floorY - R }); break; }

    const cc = Math.floor((probe.x - fx) / cell);
    const cr = Math.floor((probe.y - fy) / cell + rowAnim);
    let stop = false;
    for (let dr = -1; dr <= 1 && !stop; dr++) {
      for (let dc = -1; dc <= 1 && !stop; dc++) {
        const br = cellMap.get(key(cc + dc, cr + dr));
        if (!br) continue;
        if (!brickHit(probe, br)) continue;
        pts.push({ x: px, y: py });
        stop = true;
      }
    }
    if (stop) break;
    if (bounced) {
      pts.push({ x: probe.x, y: probe.y });
      normaliseVelocity(probe);
      bounces++;
    }
  }
  if (pts.length === 1) pts.push({ x: probe.x, y: probe.y });
  return pts;
}

function drawAim() {
  if (phase !== 'aim' || !aimDir) return;
  const pts = tracePath(aimDir, 2);

  // Walk the polyline dropping dots, fading out with distance.
  const gap = cell * 0.32;
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  const base = dark() ? '255,255,255' : '27,32,51';
  let walked = 0;

  ctx.save();
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    if (seg < 1e-3) continue;
    const ux = (b.x - a.x) / seg, uy = (b.y - a.y) / seg;
    let d = gap - (walked % gap);
    while (d < seg) {
      const prog = (walked + d) / Math.max(total, 1);
      const alpha = (1 - prog * 0.78) * 0.75;
      const rr = R * (0.52 - prog * 0.2);
      if (rr > 0.4) {
        ctx.fillStyle = `rgba(${base},${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(a.x + ux * d, a.y + uy * d, rr, 0, Math.PI * 2);
        ctx.fill();
      }
      d += gap;
    }
    walked += seg;
  }

  // Impact marker
  const last = pts[pts.length - 1];
  ctx.strokeStyle = `rgba(${base},0.5)`;
  ctx.lineWidth = Math.max(1.2, R * 0.34);
  ctx.beginPath();
  ctx.arc(last.x, last.y, R * 1.15, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function buildBallSprite() {
  const glow = Math.max(R * 2.5, R + 6);
  const s = Math.ceil(glow * 2);
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  const m = s / 2;
  const isDark = dark();

  const halo = g.createRadialGradient(m, m, R * 0.55, m, m, glow);
  halo.addColorStop(0, isDark ? 'rgba(170,205,255,0.42)' : 'rgba(40,55,95,0.2)');
  halo.addColorStop(1, isDark ? 'rgba(170,205,255,0)' : 'rgba(40,55,95,0)');
  g.fillStyle = halo;
  g.fillRect(0, 0, s, s);

  const body = g.createRadialGradient(m - R * 0.35, m - R * 0.4, R * 0.1, m, m, R);
  if (isDark) {
    body.addColorStop(0, '#ffffff');
    body.addColorStop(0.65, '#f2f5ff');
    body.addColorStop(1, '#c3ccE4');
  } else {
    body.addColorStop(0, '#5a658a');
    body.addColorStop(0.6, '#2b3350');
    body.addColorStop(1, '#171d30');
  }
  g.fillStyle = body;
  g.beginPath();
  g.arc(m, m, R, 0, Math.PI * 2);
  g.fill();

  ballSprite = c;
  ballSpriteHalf = s / 2;
}

function drawBalls() {
  if (!balls.length) return;
  if (!ballSprite) buildBallSprite();

  // Trails first, so the balls sit on top of them.
  ctx.save();
  ctx.strokeStyle = dark() ? 'rgba(190,215,255,0.17)' : 'rgba(40,55,95,0.13)';
  ctx.lineWidth = R * 1.25;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const b of balls) {
    if (b.landed || !b.trail || b.trail.length < 4) continue;
    ctx.beginPath();
    ctx.moveTo(b.trail[0], b.trail[1]);
    for (let i = 2; i < b.trail.length; i += 2) ctx.lineTo(b.trail[i], b.trail[i + 1]);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();

  for (const b of balls) {
    ctx.drawImage(ballSprite, b.x - ballSpriteHalf, b.y - ballSpriteHalf);
  }
}

function drawLauncher() {
  if (!ballSprite) buildBallSprite();
  const x = phase === 'aim' ? launchX : (nextLaunchX !== null ? nextLaunchX : launchX);

  // Soft pad under the launcher
  const pad = ctx.createRadialGradient(x, launchY + R * 0.4, 0, x, launchY + R * 0.4, cell * 0.5);
  pad.addColorStop(0, dark() ? 'rgba(150,190,255,0.2)' : 'rgba(40,55,95,0.12)');
  pad.addColorStop(1, 'rgba(150,190,255,0)');
  ctx.fillStyle = pad;
  ctx.fillRect(x - cell * 0.5, launchY - cell * 0.4, cell, cell * 0.9);

  if (phase === 'aim') {
    ctx.drawImage(ballSprite, launchX - ballSpriteHalf, launchY - ballSpriteHalf);
  }

  const remaining = phase === 'aim' ? ballCount : toFire;
  if (remaining > 0) {
    const fs = Math.round(cell * 0.29);
    ctx.font = `800 ${fs}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = C.muted;
    ctx.fillText(`×${remaining}`, x, floorY + cell * 0.18);
  }

  if (phase === 'settle' || (phase === 'fire' && nextLaunchX !== null)) {
    ctx.save();
    ctx.globalAlpha = 0.3;
    ctx.drawImage(ballSprite, nextLaunchX - ballSpriteHalf, launchY - ballSpriteHalf);
    ctx.restore();
  }
}

function drawFx() {
  for (const f of fxs) {
    const t = f.t / f.dur;
    if (f.type === 'p') {
      ctx.save();
      ctx.globalAlpha = 1 - t * t;
      ctx.translate(f.x, f.y);
      ctx.rotate(f.spin * f.t);
      ctx.fillStyle = f.color;
      const s = f.size * (1 - t * 0.45);
      roundRect(-s / 2, -s / 2, s, s, s * 0.3);
      ctx.fill();
      ctx.restore();
    } else if (f.type === 'w') {
      const e = easeOut(t);
      ctx.save();
      ctx.globalAlpha = (1 - t) * 0.75;
      ctx.strokeStyle = '#ff6b7d';
      ctx.lineWidth = cell * 0.11 * (1 - t);
      ctx.beginPath();
      ctx.arc(f.x, f.y, cell * (0.25 + e * 2.1), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    } else if (f.type === 't') {
      const grow = t < 0.18 ? easeOut(t / 0.18) : 1;
      ctx.save();
      ctx.globalAlpha = 1 - Math.max(0, (t - 0.55) / 0.45);
      ctx.translate(f.x, f.y);
      ctx.scale(grow, grow);
      ctx.font = `800 ${Math.round(cell * 0.33)}px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fillText(f.text, 0, cell * 0.025);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, 0, 0);
      ctx.restore();
    }
  }
  ctx.globalAlpha = 1;
}

function draw() {
  // Backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, C.bgTop || C.bg);
  bg.addColorStop(1, C.bg);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  if (shakeAmt > 0.2) ctx.translate(shakeX, shakeY);

  drawField();
  for (const p of pickups) drawPickup(p);
  for (const b of bricks) drawBrick(b);
  drawAim();
  drawBalls();
  drawLauncher();
  drawFx();

  ctx.restore();
}

/* ---------------------------------------------------------- main loop */

let last = 0;

function frame(ts) {
  const raw = last ? (ts - last) / 1000 : 0;
  last = ts;
  const dt = Math.min(raw, 1 / 30);

  if (rowAnim > 0) rowAnim = Math.max(0, rowAnim - dt * 5.5);
  if (shakeAmt > 0) {
    shakeAmt = Math.max(0, shakeAmt - dt * cell * 2.6);
    shakeX = rnd(-shakeAmt, shakeAmt);
    shakeY = rnd(-shakeAmt, shakeAmt);
  }
  for (const b of bricks) {
    if (b.flash > 0) b.flash = Math.max(0, b.flash - dt * 6);
    if (b.pop > 0) b.pop = Math.max(0, b.pop - dt * 5);
  }
  for (const p of pickups) if (p.pop > 0) p.pop = Math.max(0, p.pop - dt * 5);

  if (phase === 'fire') {
    const scaled = dt * speedMult;
    updateFire(scaled);
  } else if (phase === 'settle') {
    updateSettle(dt * speedMult);
  }

  stepFx(dt);
  draw();
  requestAnimationFrame(frame);
}

/* ---------------------------------------------------------- input */

function pointAt(e) {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

canvas.addEventListener('pointerdown', (e) => {
  if (phase !== 'aim') return;
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  aiming = true;
  pointer = pointAt(e);
  aimDir = aimVector(pointer.x, pointer.y);
  audio();
});

canvas.addEventListener('pointermove', (e) => {
  if (!aiming) return;
  pointer = pointAt(e);
  aimDir = aimVector(pointer.x, pointer.y);
});

function releaseAim(e) {
  if (!aiming) return;
  aiming = false;
  const p = pointAt(e);
  const dist = Math.hypot(p.x - launchX, p.y - launchY);
  if (aimDir && dist > cell * 0.35) fire();
  else aimDir = null;
}

canvas.addEventListener('pointerup', releaseAim);
canvas.addEventListener('pointercancel', () => { aiming = false; aimDir = null; });

/* ---------------------------------------------------------- hud + modal */

const ICONS = {
  soundOn: '<path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round"/>',
  soundOff: '<path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M17 9.5l5 5M22 9.5l-5 5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>',
  dark: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" fill="currentColor"/>',
  light: '<circle cx="12" cy="12" r="4.2" fill="currentColor"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
  info: '<circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.9" fill="none"/><path d="M12 11v6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="7.6" r="1.25" fill="currentColor"/>',
};

function svg(inner) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
}

const elLevel = $('#level');
const elBest = $('#best');

function paintHud() {
  if (elLevel.textContent !== String(level)) {
    elLevel.textContent = level;
    elLevel.classList.add('bump');
    setTimeout(() => elLevel.classList.remove('bump'), 130);
  }
  elBest.textContent = best;
  $('#btn-sound').innerHTML = svg(soundOn ? ICONS.soundOn : ICONS.soundOff);
  $('#btn-sound').classList.toggle('on', soundOn);
  $('#btn-theme').innerHTML = svg(theme === 'dark' ? ICONS.dark : ICONS.light);
  $('#btn-new').innerHTML = svg(ICONS.refresh);
  $('#btn-info').innerHTML = svg(ICONS.info);
  $('#btn-speed').textContent = `${speedMult}×`;
  $('#btn-speed').classList.toggle('on', speedMult > 1);
}

const modal = $('#modal');
const modalBody = $('#modal-body');

function showModal(tplId, decorate) {
  modalBody.innerHTML = '';
  const node = document.getElementById(tplId).content.cloneNode(true);
  modalBody.appendChild(node);
  if (decorate) decorate(modalBody);
  modal.classList.remove('hidden');
}

function hideModal() { modal.classList.add('hidden'); }

modal.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) {
    if (e.target === modal && phase !== 'over') hideModal();
    return;
  }
  const action = btn.dataset.action;
  if (action === 'restart') { hideModal(); newGame(); }
  else if (action === 'close') hideModal();
});

$('#btn-sound').addEventListener('click', () => {
  soundOn = !soundOn;
  if (soundOn) { audio(); tone(660, 0.06, 'sine', 0.07); }
  store(PREF_KEY, prefs());
  paintHud();
});

$('#btn-theme').addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name=theme-color]').content = theme === 'dark' ? '#0e1018' : '#f2f4fa';
  refreshColors();
  store(PREF_KEY, prefs());
  paintHud();
});

$('#btn-speed').addEventListener('click', () => {
  speedMult = speedMult >= 3 ? 1 : speedMult + 1;
  store(PREF_KEY, prefs());
  paintHud();
});

$('#btn-new').addEventListener('click', () => {
  if (phase === 'over') { newGame(); return; }
  showModal('tpl-confirm');
});

$('#btn-info').addEventListener('click', () => showModal('tpl-info'));

/* ---------------------------------------------------------- persistence */

function prefs() {
  return { best, soundOn, theme, speedMult };
}

function save() {
  if (phase === 'over') return;
  store(SAVE_KEY, {
    level, ballCount, bestAtRunStart,
    launchT: fw > 0 && launchX !== null ? (launchX - fx) / fw : 0.5,
    bricks: bricks.map((b) => [b.c, b.r, b.hp, b.kind, b.ori]),
    pickups: pickups.map((p) => [p.c, p.r]),
  });
}

function restore() {
  const p = load(PREF_KEY);
  if (p) {
    best = p.best || 1;
    soundOn = p.soundOn !== false;
    theme = p.theme === 'light' ? 'light' : 'dark';
    speedMult = [1, 2, 3].includes(p.speedMult) ? p.speedMult : 1;
  } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
    theme = 'light';
  }
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name=theme-color]').content = theme === 'dark' ? '#0e1018' : '#f2f4fa';

  const s = load(SAVE_KEY);
  if (s && Array.isArray(s.bricks) && s.bricks.length) {
    level = s.level || 1;
    bestAtRunStart = typeof s.bestAtRunStart === 'number' ? s.bestAtRunStart : best;
    ballCount = clamp(s.ballCount || 1, 1, MAX_BALLS);
    bricks = s.bricks.map(([c, r, hp, kind, ori]) => ({ c, r, hp, kind, ori, flash: 0, pop: 0 }));
    pickups = (s.pickups || []).map(([c, r]) => ({ c, r, pop: 0 }));
    reindex();
    launchT = typeof s.launchT === 'number' ? clamp(s.launchT, 0, 1) : null;
    phase = 'aim';
    return true;
  }
  return false;
}

window.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
window.addEventListener('pagehide', save);

/* ---------------------------------------------------------- boot */

const ro = new ResizeObserver(() => fit());
ro.observe(canvas);

const resumed = restore();
refreshColors();
fit();
layout();
if (!resumed) newGame();
paintHud();
requestAnimationFrame(frame);

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}

})();
