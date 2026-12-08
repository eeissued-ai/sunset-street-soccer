// Sunset Street Soccer — a top-down 4-a-side soccer game.
// Vanilla Canvas, no libraries, no network requests, no files but this one.
// Play: WASD / arrows move, Space shoot, K pass, Shift sprint, click shoot
// toward the mouse, P pause, R restart, Enter start. 90-second match.
// ?seed=N fixes the random crowd/confetti. ?shot=start|play|goal|end
// (with &seed=N) stages that scene instead of running the loop, paints
// it twice and sets window.__shotReady for a screenshot.
const FIELD = { width: 1280, height: 720 };
const PITCH = { x: 60, y: 96, w: 1160, h: 564 }; // right edge 1220, bottom 660
const GOAL = { y0: 300, y1: 420, depth: 26 };
const MATCH_SECONDS = 90;
const STEP = 1 / 60;
const BALL_R = 9;
const PLAYER_R = 16;

function createRandom(seed) {
  let a = seed | 0;
  return function random() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function dist(ax, ay, bx, by) { const dx = ax - bx, dy = ay - by; return Math.sqrt(dx * dx + dy * dy); }

const params = new URLSearchParams(window.location.search);
const shot = params.get('shot');
const seedParam = Number.parseInt(params.get('seed') ?? '', 10);
const seed = Number.isInteger(seedParam) ? seedParam : Math.floor(Math.random() * 4294967296);
const rng = createRandom(seed);

// Crowd dots in the stands, fixed by the seed so screenshots repeat.
const crowd = [];
for (let i = 0; i < 150; i += 1) {
  const top = rng() < 0.5;
  crowd.push({
    x: 40 + rng() * 1200,
    y: top ? 12 + rng() * 62 : 668 + rng() * 40,
    c: ['#ffd166', '#ef476f', '#06d6a0', '#f8f9fa', '#ff9f1c', '#4cc9f0'][Math.floor(rng() * 6)],
    r: 2.5 + rng() * 3,
  });
}

function makePlayer(team, role, number, x, y) {
  return { team, role, number, x, y, vx: 0, vy: 0, hx: x, hy: y, speed: 245 };
}
function formation() {
  return [
    makePlayer('blue', 'GK', 1, 96, 378),
    makePlayer('blue', 'DF', 2, 300, 250),
    makePlayer('blue', 'MF', 8, 390, 505),
    makePlayer('blue', 'FW', 9, 530, 378),
    makePlayer('red', 'GK', 1, 1184, 378),
    makePlayer('red', 'DF', 4, 980, 505),
    makePlayer('red', 'MF', 7, 890, 250),
    makePlayer('red', 'FW', 10, 820, 378),
  ];
}

const state = {
  screen: 'title', // title | play | goal | paused | over
  players: formation(),
  ball: { x: 640, y: 378, vx: 0, vy: 0 },
  scoreBlue: 0, scoreRed: 0,
  timeLeft: MATCH_SECONDS,
  goalTimer: 0, goalTeam: '',
  controlled: 3, // index into players: blue FW
  trail: [], particles: [],
  kickCooldown: 0, redShootCooldown: 0, saveCooldown: 0,
};

function resetPositions(kickoffTeam) {
  state.players = formation();
  state.ball = { x: 640, y: 378, vx: 0, vy: 0 };
  state.trail = [];
  // Kickoff: the conceding team gets the ball — put its forward on it.
  if (kickoffTeam === 'red') { state.players[7].x = 610; state.players[7].y = 378; }
  else { state.players[3].x = 610; state.players[3].y = 378; }
  state.controlled = 3;
}
function resetMatch() {
  resetPositions('blue');
  state.scoreBlue = 0; state.scoreRed = 0;
  state.timeLeft = MATCH_SECONDS;
  state.particles = [];
  state.screen = 'play';
}

// --- sound: tiny WebAudio beeps, generated in code, no files ---
let audioCtx = null;
function beep(freq, dur, type) {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = type || 'square'; o.frequency.value = freq;
    g.gain.setValueAtTime(0.08, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + dur);
  } catch { /* sound is optional */ }
}
function goalSound() { beep(523, 0.16); setTimeout(() => beep(659, 0.16), 140); setTimeout(() => beep(784, 0.3), 280); }
function spawnConfetti(x, y, colour) {
  for (let i = 0; i < 90; i += 1) {
    state.particles.push({
      x, y, vx: (rng() - 0.5) * 420, vy: -80 - rng() * 320,
      life: 1.4 + rng() * 0.8, t: 0,
      c: colour || ['#ffd166', '#ef476f', '#06d6a0', '#4cc9f0', '#f8f9fa'][Math.floor(rng() * 5)],
      s: 4 + rng() * 5,
    });
  }
}

// --- input ---
const keys = {};
let mouse = { x: 640, y: 378, clicked: false };
let shootQueued = false, passQueued = false, confirmQueued = false, pauseQueued = false, restartQueued = false;
const canvas = document.getElementById('game');
const statusEl = document.getElementById('status');
function announce(msg) { statusEl.textContent = msg; }
window.addEventListener('keydown', (e) => {
  if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space'].includes(e.code)) e.preventDefault();
  keys[e.code] = true;
  if (e.repeat) return;
  if (e.code === 'Space' || e.code === 'KeyJ') shootQueued = true;
  if (e.code === 'KeyK') passQueued = true;
  if (e.code === 'Enter') confirmQueued = true;
  if (e.code === 'KeyP' || e.code === 'Escape') pauseQueued = true;
  if (e.code === 'KeyR') restartQueued = true;
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
canvas.addEventListener('pointerdown', (e) => {
  const r = canvas.getBoundingClientRect();
  const sx = FIELD.width / r.width, sy = FIELD.height / r.height;
  mouse.x = (e.clientX - r.left) * sx; mouse.y = (e.clientY - r.top) * sy;
  mouse.clicked = true;
  confirmQueued = true;
});
function inputVector() {
  let x = 0, y = 0;
  if (keys['KeyA'] || keys['ArrowLeft']) x -= 1;
  if (keys['KeyD'] || keys['ArrowRight']) x += 1;
  if (keys['KeyW'] || keys['ArrowUp']) y -= 1;
  if (keys['KeyS'] || keys['ArrowDown']) y += 1;
  if (x && y) { x *= 0.7071; y *= 0.7071; }
  return { x, y };
}
function nearestBlueToBall() {
  let best = 1, bestD = Infinity;
  for (let i = 1; i <= 3; i += 1) {
    const p = state.players[i];
    const d = dist(p.x, p.y, state.ball.x, state.ball.y);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}
function nearestRedToBall() {
  let best = 5, bestD = Infinity;
  for (let i = 5; i <= 7; i += 1) {
    const p = state.players[i];
    const d = dist(p.x, p.y, state.ball.x, state.ball.y);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}
function movePlayer(p, tx, ty, speed, dt) {
  const dx = tx - p.x, dy = ty - p.y, d = Math.sqrt(dx * dx + dy * dy);
  if (d < 4) { p.vx *= 0.8; p.vy *= 0.8; return; }
  p.vx = (dx / d) * speed; p.vy = (dy / d) * speed;
  p.x = clamp(p.x + p.vx * dt, PITCH.x + PLAYER_R, PITCH.x + PITCH.w - PLAYER_R);
  p.y = clamp(p.y + p.vy * dt, PITCH.y + PLAYER_R, PITCH.y + PITCH.h - PLAYER_R);
}
function kickBall(px, py, vx, vy) {
  const d = dist(px, py, state.ball.x, state.ball.y);
  if (d > PLAYER_R + BALL_R + 8) return false;
  const dx = state.ball.x - px, dy = state.ball.y - py, len = Math.max(1, Math.sqrt(dx * dx + dy * dy));
  state.ball.vx = (dx / len) * 260 + vx * 1.1;
  state.ball.vy = (dy / len) * 260 + vy * 1.1;
  beep(220, 0.06, 'triangle');
  return true;
}
function shootBall(fromX, fromY, targetX, targetY, power) {
  const dx = targetX - fromX, dy = targetY - fromY, len = Math.max(1, Math.sqrt(dx * dx + dy * dy));
  state.ball.vx = (dx / len) * power; state.ball.vy = (dy / len) * power;
  beep(330, 0.09, 'triangle');
}
function doShoot() {
  const p = state.players[state.controlled];
  if (dist(p.x, p.y, state.ball.x, state.ball.y) > PLAYER_R + BALL_R + 14) return;
  // Aim at the far corner from the goalkeeper: if the keeper is high,
  // shoot low, and vice versa.
  const gkY = state.players[4].y;
  const aimY = gkY < 360 ? 414 : 306;
  shootBall(state.ball.x, state.ball.y, PITCH.x + PITCH.w + 30, aimY, keys['ShiftLeft'] || keys['ShiftRight'] ? 780 : 700);
}
function doPass() {
  const p = state.players[state.controlled];
  if (dist(p.x, p.y, state.ball.x, state.ball.y) > PLAYER_R + BALL_R + 14) return;
  let best = null, bestScore = -Infinity;
  for (let i = 1; i <= 3; i += 1) {
    if (i === state.controlled) continue;
    const t = state.players[i];
    const score = t.x - dist(t.x, t.y, state.ball.x, state.ball.y) * 0.4;
    if (score > bestScore) { bestScore = score; best = t; }
  }
  if (best) shootBall(state.ball.x, state.ball.y, best.x, best.y, 470);
}
function doMouseShoot() {
  const p = state.players[state.controlled];
  if (dist(p.x, p.y, state.ball.x, state.ball.y) > PLAYER_R + BALL_R + 14) return;
  shootBall(state.ball.x, state.ball.y, mouse.x, mouse.y, 620);
}

// --- simulation: one fixed step ---
function stepWorld(dt) {
  if (state.kickCooldown > 0) state.kickCooldown -= dt;
  if (state.redShootCooldown > 0) state.redShootCooldown -= dt;
  if (state.saveCooldown > 0) state.saveCooldown -= dt;
  // Controlled player: nearest blue outfield player, with hysteresis.
  const nb = nearestBlueToBall();
  if (nb !== state.controlled) {
    const cur = state.players[state.controlled], nxt = state.players[nb];
    if (dist(nxt.x, nxt.y, state.ball.x, state.ball.y) + 30 < dist(cur.x, cur.y, state.ball.x, state.ball.y)) state.controlled = nb;
  }
  const iv = inputVector();
  const sprint = keys['ShiftLeft'] || keys['ShiftRight'];
  const ctrl = state.players[state.controlled];
  const cspeed = sprint ? 360 : 285;
  ctrl.vx = iv.x * cspeed; ctrl.vy = iv.y * cspeed;
  ctrl.x = clamp(ctrl.x + ctrl.vx * dt, PITCH.x + PLAYER_R, PITCH.x + PITCH.w - PLAYER_R);
  ctrl.y = clamp(ctrl.y + ctrl.vy * dt, PITCH.y + PLAYER_R, PITCH.y + PITCH.h - PLAYER_R);

  // AI teammates: the nearest outfield blue chases a loose ball, the
  // rest drift to support spots that lean toward the ball.
  const chaseBlue = nearestBlueToBall();
  const ballSpeedBlue = Math.sqrt(state.ball.vx * state.ball.vx + state.ball.vy * state.ball.vy);
  for (let i = 1; i <= 3; i += 1) {
    if (i === state.controlled) continue;
    const p = state.players[i];
    if (i === chaseBlue && ballSpeedBlue < 300) { movePlayer(p, state.ball.x, state.ball.y, 250, dt); continue; }
    const tx = clamp(p.hx + (state.ball.x - 640) * 0.3, PITCH.x + 40, PITCH.x + PITCH.w - 40);
    const ty = clamp(p.hy + (state.ball.y - 378) * 0.35, PITCH.y + 40, PITCH.y + PITCH.h - 40);
    movePlayer(p, tx, ty, 205, dt);
  }
  // AI opponents: nearest chases a slow ball, the rest hold formation.
  // A fast ball (a shot in flight) is left alone — defenders do not
  // teleport in front of it, so a clean shot reaches the keeper.
  const ballSpeed = Math.sqrt(state.ball.vx * state.ball.vx + state.ball.vy * state.ball.vy);
  const nr = nearestRedToBall();
  for (let i = 5; i <= 7; i += 1) {
    const p = state.players[i];
    if (i === nr && ballSpeed < 300) movePlayer(p, state.ball.x, state.ball.y, 240, dt);
    else movePlayer(p, p.hx, p.hy, 205, dt);
  }
  // Goalkeepers: track the ball along their line, but lag toward the
  // centre — a fast shot to a far corner can still beat them, while a
  // slow dribble cannot. They do not dive to the ball's exact line.
  for (const gk of [state.players[0], state.players[4]]) {
    const gx = gk.team === 'blue' ? PITCH.x + 32 : PITCH.x + PITCH.w - 32;
    const gy = clamp(360 + (state.ball.y - 360) * 0.3, GOAL.y0 - 8, GOAL.y1 + 8);
    movePlayer(gk, gx, gy, 110, dt);
  }
  // Red AI shoots when it has the ball close to the blue goal.
  if (state.redShootCooldown <= 0) {
    const rp = state.players[nr];
    const dBall = dist(rp.x, rp.y, state.ball.x, state.ball.y);
    const dGoal = dist(state.ball.x, state.ball.y, PITCH.x, 378);
    if (dBall < 36 && dGoal < 360) {
      const gkY = state.players[0].y;
      const aimY = gkY < 360 ? 414 : 306;
      shootBall(state.ball.x, state.ball.y, PITCH.x - 20, aimY, 540);
      state.redShootCooldown = 2.5;
    }
  }
  // Ball vs players: dribble / kick on contact. Goalkeepers save fast
  // shots heading for their goal instead of letting the ball through.
  for (const p of state.players) {
    const d = dist(p.x, p.y, state.ball.x, state.ball.y);
    if (p.role === 'GK' && state.saveCooldown <= 0 && d < 20) {
      const towardGoal = (p.team === 'blue' && state.ball.vx < -120) || (p.team === 'red' && state.ball.vx > 120);
      if (towardGoal) {
        state.ball.vx = p.team === 'blue' ? 500 : -500;
        state.ball.vy = (378 - state.ball.y) * 2.2;
        state.saveCooldown = 0.6; beep(180, 0.08, 'triangle');
        continue;
      }
    }
    // One clean kick per contact: while the cooldown runs the ball is
    // left alone, so a player cannot drag it back into a corner frame
    // after frame — the ball rolls free after every kick.
    if (d < PLAYER_R + BALL_R && d > 0.01 && state.kickCooldown <= 0) {
      const nx = (state.ball.x - p.x) / d, ny = (state.ball.y - p.y) / d;
      state.ball.x = p.x + nx * (PLAYER_R + BALL_R);
      state.ball.y = p.y + ny * (PLAYER_R + BALL_R);
      {
        state.kickCooldown = 0.18;
        if (p.role === 'GK') {
          state.ball.vx = p.team === 'blue' ? 430 : -430;
          state.ball.vy = (378 - state.ball.y) * 1.6;
        } else if (state.players[state.controlled] === p) {
          // The human player dribbles: the ball stays with their feet
          // at their own speed, so they can carry it to the goal.
          const pv = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
          if (pv > 60) { state.ball.vx = p.vx; state.ball.vy = p.vy; }
          else { state.ball.vx = nx * 120; state.ball.vy = ny * 120; }
        } else {
          // AI players kick upfield toward the goal they attack, so the
          // ball never gets walked into a corner and left there.
          const gx = p.team === 'blue' ? PITCH.x + PITCH.w + 20 : PITCH.x - 20;
          const gy = state.ball.y < 378 ? 340 : 416;
          const dx = gx - state.ball.x, dy = gy - state.ball.y, len = Math.max(1, Math.sqrt(dx * dx + dy * dy));
          state.ball.vx = (dx / len) * 230; state.ball.vy = (dy / len) * 230;
        }
        beep(200, 0.05, 'triangle');
      }
    }
  }
  // Ball physics: friction, walls, goals.
  state.ball.x += state.ball.vx * dt; state.ball.y += state.ball.vy * dt;
  const fast = Math.sqrt(state.ball.vx * state.ball.vx + state.ball.vy * state.ball.vy) > 350;
  const fr = fast ? 0.99 : 0.992;
  state.ball.vx *= fr; state.ball.vy *= fr;
  if (Math.abs(state.ball.vx) < 4) state.ball.vx = 0;
  if (Math.abs(state.ball.vy) < 4) state.ball.vy = 0;
  state.trail.push({ x: state.ball.x, y: state.ball.y });
  if (state.trail.length > 14) state.trail.shift();
  // A goal needs a real shot: the ball must cross the line fast.
  // A slow dribble is bounced back, so nobody can walk the ball in.
  const inMouth = state.ball.y > GOAL.y0 && state.ball.y < GOAL.y1;
  if (state.ball.x - BALL_R < PITCH.x) {
    if (inMouth && state.ball.vx < -320) return goalScored('red');
    state.ball.x = PITCH.x + BALL_R; state.ball.vx = Math.abs(state.ball.vx) * 0.7;
  }
  if (state.ball.x + BALL_R > PITCH.x + PITCH.w) {
    if (inMouth && state.ball.vx > 320) return goalScored('blue');
    state.ball.x = PITCH.x + PITCH.w - BALL_R; state.ball.vx = -Math.abs(state.ball.vx) * 0.7;
  }
  if (state.ball.y - BALL_R < PITCH.y) { state.ball.y = PITCH.y + BALL_R; state.ball.vy = Math.abs(state.ball.vy) * 0.7; }
  if (state.ball.y + BALL_R > PITCH.y + PITCH.h) { state.ball.y = PITCH.y + PITCH.h - BALL_R; state.ball.vy = -Math.abs(state.ball.vy) * 0.7; }
  // Clock.
  state.timeLeft -= dt;
  if (state.timeLeft <= 0) { state.timeLeft = 0; state.screen = 'over'; announce(`Full time. Blue ${state.scoreBlue}, Red ${state.scoreRed}.`); }
  // Particles.
  for (const pt of state.particles) { pt.t += dt; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vy += 520 * dt; }
  state.particles = state.particles.filter((pt) => pt.t < pt.life);
  return null;
}
function goalScored(team) {
  if (team === 'blue') state.scoreBlue += 1; else state.scoreRed += 1;
  state.goalTeam = team; state.goalTimer = 2.2; state.screen = 'goal';
  const gx = team === 'blue' ? PITCH.x + PITCH.w - 10 : PITCH.x + 10;
  spawnConfetti(gx, 378, team === 'blue' ? '#4cc9f0' : '#ef476f');
  goalSound();
  announce(`Goal! ${team === 'blue' ? 'Blue' : 'Red'} scores. Blue ${state.scoreBlue}, Red ${state.scoreRed}.`);
  return 'goal';
}
function step(dt) {
  if (state.screen === 'play') stepWorld(dt);
  else if (state.screen === 'goal') {
    state.goalTimer -= dt;
    for (const pt of state.particles) { pt.t += dt; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vy += 520 * dt; }
    state.particles = state.particles.filter((pt) => pt.t < pt.life);
    if (state.goalTimer <= 0) {
      resetPositions(state.goalTeam === 'blue' ? 'red' : 'blue');
      state.screen = state.timeLeft <= 0 ? 'over' : 'play';
    }
  }
}

// --- rendering ---
const ctx = canvas.getContext('2d');
const view = { scale: 1, x: 0, y: 0 };
function resize() {
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(window.innerWidth * ratio);
  canvas.height = Math.round(window.innerHeight * ratio);
  view.scale = Math.min(canvas.width / FIELD.width, canvas.height / FIELD.height);
  view.x = (canvas.width - FIELD.width * view.scale) / 2;
  view.y = (canvas.height - FIELD.height * view.scale) / 2;
}
window.addEventListener('resize', resize);
function fmtClock(sec) {
  const s = Math.max(0, Math.ceil(sec));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}
function drawPitch() {
  // Sunset sky behind the pitch, crowd stands top and bottom.
  const sky = ctx.createLinearGradient(0, 0, 0, FIELD.height);
  sky.addColorStop(0, '#2b1055'); sky.addColorStop(0.45, '#7597de'); sky.addColorStop(1, '#ff7e5f');
  ctx.fillStyle = sky; ctx.fillRect(0, 0, FIELD.width, FIELD.height);
  for (const c of crowd) { ctx.fillStyle = c.c; ctx.beginPath(); ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2); ctx.fill(); }
  // Striped grass.
  for (let i = 0; i < 10; i += 1) {
    ctx.fillStyle = i % 2 ? '#2e9e46' : '#2a8a3e';
    ctx.fillRect(PITCH.x + i * (PITCH.w / 10), PITCH.y, PITCH.w / 10 + 1, PITCH.h);
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 3;
  ctx.strokeRect(PITCH.x, PITCH.y, PITCH.w, PITCH.h);
  ctx.beginPath(); ctx.moveTo(640, PITCH.y); ctx.lineTo(640, PITCH.y + PITCH.h); ctx.stroke();
  ctx.beginPath(); ctx.arc(640, 378, 82, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(640, 378, 5, 0, Math.PI * 2); ctx.fill();
  // Penalty boxes and goal areas.
  ctx.strokeRect(PITCH.x, 210, 150, 336); ctx.strokeRect(PITCH.x + PITCH.w - 150, 210, 150, 336);
  ctx.strokeRect(PITCH.x, 278, 62, 200); ctx.strokeRect(PITCH.x + PITCH.w - 62, 278, 62, 200);
  ctx.beginPath(); ctx.arc(PITCH.x + 150, 378, 70, -Math.PI / 3, Math.PI / 3); ctx.stroke();
  ctx.beginPath(); ctx.arc(PITCH.x + PITCH.w - 150, 378, 70, Math.PI * 2 / 3, Math.PI * 4 / 3); ctx.stroke();
  // Goals: white frame + net, outside the pitch.
  for (const side of ['left', 'right']) {
    const gx = side === 'left' ? PITCH.x - GOAL.depth : PITCH.x + PITCH.w;
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fillRect(gx, GOAL.y0, GOAL.depth, GOAL.y1 - GOAL.y0);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 4;
    ctx.strokeRect(gx, GOAL.y0, GOAL.depth, GOAL.y1 - GOAL.y0);
    ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.lineWidth = 1;
    for (let y = GOAL.y0 + 15; y < GOAL.y1; y += 15) { ctx.beginPath(); ctx.moveTo(gx, y); ctx.lineTo(gx + GOAL.depth, y); ctx.stroke(); }
    for (let x = gx + 8; x < gx + GOAL.depth; x += 8) { ctx.beginPath(); ctx.moveTo(x, GOAL.y0); ctx.lineTo(x, GOAL.y1); ctx.stroke(); }
  }
  // Corner flags.
  ctx.fillStyle = '#ffd166';
  for (const [fx, fy] of [[PITCH.x, PITCH.y], [PITCH.x + PITCH.w, PITCH.y], [PITCH.x, PITCH.y + PITCH.h], [PITCH.x + PITCH.w, PITCH.y + PITCH.h]]) {
    ctx.fillRect(fx - 2, fy - 22, 3, 22);
    ctx.beginPath(); ctx.moveTo(fx + 1, fy - 22); ctx.lineTo(fx + 16, fy - 17); ctx.lineTo(fx + 1, fy - 12); ctx.fill();
  }
}
function drawPlayer(p, now) {
  // Shadow.
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath(); ctx.ellipse(p.x + 3, p.y + 12, 15, 6, 0, 0, Math.PI * 2); ctx.fill();
  const isCtrl = state.players[state.controlled] === p && state.screen !== 'title';
  if (isCtrl) {
    ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R + 7 + Math.sin(now / 180) * 2, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#ffd166';
    ctx.beginPath(); ctx.moveTo(p.x, p.y - PLAYER_R - 16); ctx.lineTo(p.x - 6, p.y - PLAYER_R - 26); ctx.lineTo(p.x + 6, p.y - PLAYER_R - 26); ctx.fill();
  }
  const colour = p.team === 'blue' ? (p.role === 'GK' ? '#ff9f1c' : '#2563eb') : (p.role === 'GK' ? '#9d4edd' : '#dc2626');
  ctx.fillStyle = colour;
  ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.font = 'bold 15px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(String(p.number), p.x, p.y + 1);
}
function drawBall() {
  for (let i = 0; i < state.trail.length; i += 1) {
    const t = state.trail[i];
    ctx.fillStyle = `rgba(255,255,255,${0.05 + 0.2 * (i / state.trail.length)})`;
    ctx.beginPath(); ctx.arc(t.x, t.y, BALL_R * (0.4 + 0.5 * (i / state.trail.length)), 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath(); ctx.ellipse(state.ball.x + 3, state.ball.y + 7, 9, 4, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(state.ball.x, state.ball.y, BALL_R, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#111'; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(state.ball.x, state.ball.y, 3, 0, Math.PI * 2); ctx.fill();
}
function drawHud() {
  ctx.fillStyle = 'rgba(20,12,40,0.85)'; ctx.fillRect(0, 0, FIELD.width, 84);
  ctx.font = 'bold 22px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#ffd166';
  ctx.fillText('SUNSET STREET SOCCER', 24, 42);
  // Scoreboard, centre.
  const cx = FIELD.width / 2;
  ctx.font = 'bold 34px system-ui, sans-serif'; ctx.textAlign = 'center';
  ctx.fillStyle = '#2563eb'; ctx.fillRect(cx - 210, 14, 130, 56);
  ctx.fillStyle = '#dc2626'; ctx.fillRect(cx + 80, 14, 130, 56);
  ctx.fillStyle = '#fff';
  ctx.fillText('BLUE ' + state.scoreBlue, cx - 145, 44);
  ctx.fillText(state.scoreRed + ' RED', cx + 145, 44);
  ctx.fillStyle = '#fff'; ctx.fillRect(cx - 80, 14, 160, 56);
  ctx.fillStyle = '#111'; ctx.fillText(fmtClock(state.timeLeft), cx, 44);
}
function drawHelpBar() {
  ctx.fillStyle = 'rgba(20,12,40,0.78)'; ctx.fillRect(0, 672, FIELD.width, 48);
  ctx.font = '17px system-ui, sans-serif'; ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('WASD / arrows move   •   Space shoot   •   K pass   •   Shift sprint   •   Click shoot at mouse   •   P pause   •   R restart', FIELD.width / 2, 696);
}
function drawParticles() {
  for (const pt of state.particles) {
    ctx.globalAlpha = Math.max(0, 1 - pt.t / pt.life);
    ctx.fillStyle = pt.c; ctx.fillRect(pt.x, pt.y, pt.s, pt.s);
  }
  ctx.globalAlpha = 1;
}
function drawPanel(title, lines, prompt, titleColour) {
  ctx.fillStyle = 'rgba(10,6,24,0.38)'; ctx.fillRect(0, 0, FIELD.width, FIELD.height);
  const w = 720, h = 150 + lines.length * 36;
  const x = (FIELD.width - w) / 2, y = (FIELD.height - h) / 2;
  ctx.fillStyle = 'rgba(24,16,48,0.94)'; ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 3; ctx.strokeRect(x, y, w, h);
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = titleColour || '#fff'; ctx.font = 'bold 52px system-ui, sans-serif';
  ctx.fillText(title, FIELD.width / 2, y + 78);
  ctx.fillStyle = '#e8e8f0'; ctx.font = '22px system-ui, sans-serif';
  lines.forEach((line, i) => ctx.fillText(line, FIELD.width / 2, y + 128 + i * 36));
  ctx.fillStyle = '#ffd166'; ctx.font = 'bold 22px system-ui, sans-serif';
  ctx.fillText(prompt, FIELD.width / 2, y + h - 28);
}
function draw(now) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#1a0f2e'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(view.scale, 0, 0, view.scale, view.x, view.y);
  drawPitch();
  for (const p of state.players) drawPlayer(p, now);
  drawBall();
  drawParticles();
  drawHud();
  if (state.screen === 'play' || state.screen === 'goal' || state.screen === 'paused') drawHelpBar();
  if (state.screen === 'title') {
    drawPanel('SUNSET STREET SOCCER', [
      'Top-down 4-a-side soccer at sunset. Blue attacks right, Red attacks left.',
      'Control the blue player with the gold ring — it switches to whoever is nearest the ball.',
      'WASD / arrows move  •  Space shoot  •  K pass  •  Shift sprint  •  Click to shoot at the mouse',
      'First to the most goals in 90 seconds wins.',
    ], 'Press Enter, Space or click to kick off', '#ffd166');
  } else if (state.screen === 'goal') {
    const team = state.goalTeam === 'blue' ? 'BLUE' : 'RED';
    drawPanel('GOAL!', [`${team} scores!`, `Blue ${state.scoreBlue}  —  ${state.scoreRed} Red`, `${fmtClock(state.timeLeft)} left on the clock`], '', state.goalTeam === 'blue' ? '#4cc9f0' : '#ef476f');
  } else if (state.screen === 'paused') {
    drawPanel('PAUSED', ['Take a breath. The match is waiting.'], 'Press P to resume');
  } else if (state.screen === 'over') {
    const winner = state.scoreBlue > state.scoreRed ? 'BLUE WINS!' : state.scoreRed > state.scoreBlue ? 'RED WINS!' : 'IT IS A DRAW!';
    drawPanel('FULL TIME', [`Blue ${state.scoreBlue}  —  ${state.scoreRed} Red`, winner, 'Thanks for playing Sunset Street Soccer.'], 'Press R to play again', '#ffd166');
  }
  if (state.screen === 'goal') drawParticles();
}

// --- screenshot staging: play the real rules forward, deterministically ---
function stageShot(name) {
  resetMatch();
  if (name === 'start') {
    resetPositions('blue'); state.scoreBlue = 0; state.scoreRed = 0; state.timeLeft = MATCH_SECONDS; state.screen = 'title';
    return;
  }
  if (name === 'end') {
    state.scoreBlue = 2; state.scoreRed = 1; state.timeLeft = 0; state.screen = 'over';
    state.players[3].x = 700; state.players[3].y = 320;
    state.players[7].x = 560; state.players[7].y = 430;
    state.ball.x = 640; state.ball.y = 378; state.ball.vx = 0; state.ball.vy = 0;
    return;
  }
  if (name === 'goal') {
    state.scoreBlue = 2; state.scoreRed = 0; state.timeLeft = 32; state.screen = 'goal';
    state.goalTeam = 'blue'; state.goalTimer = 1.4;
    state.ball.x = PITCH.x + PITCH.w - 4; state.ball.y = 360; state.ball.vx = 0; state.ball.vy = 0;
    state.players[3].x = 1020; state.players[3].y = 360;
    state.players[6].x = 950; state.players[6].y = 300;
    spawnConfetti(PITCH.x + PITCH.w - 10, 360, '#4cc9f0');
    return;
  }
  // play: 43 seconds in, Blue 1-0 up, ball with the blue forward near the red box.
  state.scoreBlue = 1; state.scoreRed = 0; state.timeLeft = 47; state.screen = 'play';
  state.ball.x = 880; state.ball.y = 340; state.ball.vx = 180; state.ball.vy = 40;
  state.trail = [{ x: 840, y: 330 }, { x: 855, y: 334 }, { x: 868, y: 337 }];
  state.players[3].x = 845; state.players[3].y = 352;
  state.players[2].x = 700; state.players[2].y = 480;
  state.players[1].x = 480; state.players[1].y = 260;
  state.players[6].x = 930; state.players[6].y = 300;
  state.players[7].x = 810; state.players[7].y = 420;
  state.players[5].x = 1010; state.players[5].y = 470;
  state.controlled = 3;
}
function runShot(name) {
  stageShot(name);
  resize();
  let painted = 0;
  function paint() {
    draw(performance.now());
    painted += 1;
    if (painted < 2) requestAnimationFrame(paint);
    else window.__shotReady = true;
  }
  requestAnimationFrame(paint);
}
function runGame() {
  resize();
  let last = performance.now(), acc = 0;
  function handleActions() {
    if (restartQueued) {
      restartQueued = false; shootQueued = false; passQueued = false; confirmQueued = false; pauseQueued = false;
      if (state.screen !== 'title') { resetMatch(); announce('New match. Blue 0, Red 0.'); }
      return;
    }
    if (pauseQueued) {
      pauseQueued = false;
      if (state.screen === 'play') { state.screen = 'paused'; announce('Paused.'); }
      else if (state.screen === 'paused') { state.screen = 'play'; announce('Playing.'); }
      return;
    }
    if (confirmQueued) {
      confirmQueued = false;
      if (state.screen === 'title') { resetMatch(); announce('Playing. Blue attacks right.'); }
      else if (state.screen === 'over') { resetMatch(); announce('New match.'); }
      else if (mouse.clicked) { doMouseShoot(); }
      mouse.clicked = false;
      return;
    }
    if (shootQueued) { shootQueued = false; if (state.screen === 'play') doShoot(); }
    if (passQueued) { passQueued = false; if (state.screen === 'play') doPass(); }
    if (mouse.clicked) { mouse.clicked = false; if (state.screen === 'play') doMouseShoot(); }
  }
  function frame(now) {
    requestAnimationFrame(frame);
    acc += Math.min((now - last) / 1000, 0.25); last = now;
    handleActions();
    while (acc >= STEP) { step(STEP); acc -= STEP; }
    draw(now);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.screen === 'play') { state.screen = 'paused'; announce('Paused.'); }
  });
  announce('Sunset Street Soccer. Press Enter, Space or click to kick off.');
  requestAnimationFrame(frame);
}

// Debug hook for play-testing: read-only snapshot of the match.
window.__debugState = () => ({
  screen: state.screen, scoreBlue: state.scoreBlue, scoreRed: state.scoreRed,
  timeLeft: Math.round(state.timeLeft * 10) / 10,
  ball: { x: Math.round(state.ball.x), y: Math.round(state.ball.y), vx: Math.round(state.ball.vx), vy: Math.round(state.ball.vy) },
  controlled: state.controlled,
  players: state.players.map((p) => ({ team: p.team, role: p.role, x: Math.round(p.x), y: Math.round(p.y) })),
});

if (shot) runShot(shot);
else runGame();
