import * as THREE from 'three';
import './style.css';
import { CONFIG } from './sim/config.js';
import { createWorld, step, getPlayer } from './sim/world.js';
import { botInput } from './sim/bot.js';
import { defaultRoster, PLAYER_ID } from './sim/roster.js';
import { createScene } from './render/scene.js';
import { KiteViews } from './render/kites.js';
import { createInput } from './input.js';
import { createHud } from './hud.js';
import { createAudio } from './audio.js';
import { createOffscreenMarkers } from './render/offscreen.js';
import { SEATS, SEAT_COLORS, SERVER_PORT, seatAnchor } from './net/protocol.js';
import { NetClient } from './net/client.js';
import { createLobby } from './lobby.js';

const params = new URLSearchParams(location.search);
const roundSeconds = Number(params.get('round')) || CONFIG.roundSeconds;
// Dev: Vite serves the page and the game server runs beside it. Production: one server does both.
// Where the game server is:
// - dev: beside the Vite dev server on this machine (also works from a phone on the same Wi-Fi)
// - production: VITE_SERVER_URL set at build time (e.g. the Render service), else this page's own address
// - ?server=https://... overrides both, for testing
const httpBase = (params.get('server') ||
  (import.meta.env.DEV ? `${location.protocol}//${location.hostname}:${SERVER_PORT}` : import.meta.env.VITE_SERVER_URL || location.origin)
).replace(/\/+$/, '');
const wsBase = httpBase.replace(/^http/, 'ws');
const lag = Number(params.get('lag')) || 0; // ?lag=120 adds round-trip delay to test prediction

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
document.getElementById('app').appendChild(renderer.domElement);

// Every location has the same 20 rooftops; fliers only appear on the ones in use.
const seatAnchors = Array.from({ length: SEATS }, (_, i) => seatAnchor(i));
const world3d = createScene(seatAnchors, SEAT_COLORS, 'lahore');
const { scene, camera, skyGroup, update: updateScene, setSeats, setTheme } = world3d;

// Each location has its own sky, light and skyline.
function useTheme(id) {
  renderer.toneMappingExposure = setTheme(id).exposure;
}
skyGroup.updateMatrixWorld(true);
const views = new KiteViews(skyGroup, [], null);
const input = createInput();
const hud = createHud(null);
const audio = createAudio();
const markers = createOffscreenMarkers([], null);
if (input.isTouch) document.body.classList.add('touch');

const $ = (id) => document.getElementById(id);

// ---------------- Modes ----------------
// lobby:    attract world behind the lobby card
// practice: local world, you + 5 bots
// online:   server world via NetClient
let mode = 'lobby';
let world = null; // practice world
let net = null; // online connection
let localId = null;
let portrait = false;

const roster = defaultRoster();
const attract = createWorld({ players: roster.map((p) => ({ ...p, isBot: true })), roundSeconds: 99999 });

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  portrait = w / h < 1;
  camera.fov = portrait ? 84 : 60;
  camera.updateProjectionMatrix();
  views.setResolution(w * renderer.getPixelRatio(), h * renderer.getPixelRatio());
}
addEventListener('resize', resize);
resize();

function setMode(next) {
  mode = next;
  document.body.dataset.mode = next;
  $('start').hidden = next !== 'lobby';
  $('end').hidden = true;
  hud.reset();
  markers.hideAll();
  if (next === 'lobby') { audio.silence(); useTheme('lahore'); lobby.show(); }
  else lobby.hide();
}

function startPractice() {
  audio.init();
  world = createWorld({ players: roster, roundSeconds });
  localId = PLAYER_ID;
  hud.setLocal(localId);
  useTheme('practice');
  $('netinfo').textContent = 'Practice';
  setMode('practice');
}

async function joinOnline(locationId, token) {
  audio.init();
  // Chrome's game connection to Cloudflare sometimes fails at the very first step (it never reaches the
  // server) while the next attempt works, so a connection that couldn't be made is retried a few times.
  let client;
  for (let attempt = 0; ; attempt++) {
    client = new NetClient({ url: wsBase, token, location: locationId, lag });
    try {
      await client.connect(); // throws 'full', 'auth', 'unreachable'...
      break;
    } catch (err) {
      if (err.message !== 'unreachable' || attempt >= 11) throw err;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  net = client;
  localId = client.id;
  hud.setLocal(localId);
  client.onEvents = handleEvents;
  client.onClose = (reason) => {
    if (net !== client) return;
    net = null;
    setMode('lobby');
    lobby.message(
      reason === 'replaced' ? 'You joined from another tab or location, so this one left the game.'
        : reason === 'idle' ? 'You were away for a few minutes, so your seat was freed. Join again any time.'
          : 'Lost connection to the server.',
    );
  };
  useTheme(client.location.id);
  $('netinfo').textContent = client.location.name;
  setMode('online');
}

function leave() {
  if (net) { const n = net; net = null; n.close(); }
  world = null;
  setMode('lobby');
}

// No sound from a background tab; it comes back with the game when you return.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) audio.silence();
  else if (mode !== 'lobby') audio.init();
});

const lobby = createLobby({ httpBase, onPractice: startPractice, onJoin: joinOnline });
$('again').addEventListener('click', () => { if (mode === 'practice') startPractice(); });
$('leave').addEventListener('click', leave);
$('end-leave').addEventListener('click', leave);

// ---------------- What to draw this frame ----------------
function currentView() {
  if (mode === 'online') return net?.view() || null;
  if (mode === 'practice') return world;
  return attract;
}
function currentLocalId() {
  return mode === 'lobby' ? PLAYER_ID : localId;
}

// Keep kites, markers and rooftop fliers in step with who's in the room.
let rosterKey = '';
function syncRoster(w) {
  const me = currentLocalId();
  const key = `${me}|${w.players.map((p) => p.id).join(',')}`;
  if (key === rosterKey) return;
  rosterKey = key;
  views.sync(w.players, me);
  markers.sync(w.players, me);
  setSeats(new Map(w.players.map((p) => [p.seat, p.color])));
}

// Camera follows your kite loosely, framing the fight above the rooftops.
const camPos = new THREE.Vector3(0, 24, 40);
const camLook = new THREE.Vector3(0, 60, -40);
const tmp = new THREE.Vector3();
const defaultFocus = new THREE.Vector3();
const camTarget = new THREE.Vector3();
function updateCamera(w, dt) {
  const id = currentLocalId();
  const me = getPlayer(w, id);
  const anchorX = me ? me.anchor.x : 0;
  const focus = me && me.alive && me.kite ? me.kite.pos : { x: anchorX, y: 60 };

  // Frame the fight: lean toward nearby kites and pull back until they fit on screen.
  const nearby = w.players.filter((p) => p.alive && p.kite && p.id !== id && Math.abs(p.kite.pos.x - focus.x) < 130);
  let cx = focus.x;
  if (nearby.length) cx = focus.x * 0.6 + (nearby.reduce((s, p) => s + p.kite.pos.x, 0) / nearby.length) * 0.4;
  let spread = 28;
  for (const p of nearby) spread = Math.max(spread, Math.abs(p.kite.pos.x - cx));
  spread = Math.max(spread, Math.abs(focus.x - cx));
  const halfH = THREE.MathUtils.degToRad(camera.fov / 2);
  const halfW = Math.atan(Math.tan(halfH) * camera.aspect);
  const needDist = (spread + 14) / Math.tan(halfW);
  const minBack = portrait ? 30 : 24;
  // Portrait screens are narrow: keep kites big and let the edge arrows cover the rest.
  const back = THREE.MathUtils.clamp(needDist - 45, minBack, portrait ? 50 : 80);

  const k = 1 - Math.exp(-2 * dt);
  skyGroup.localToWorld(tmp.set(cx, focus.y, 0));
  skyGroup.localToWorld(defaultFocus.set(anchorX + (cx - anchorX) * 0.5, 10, 0));
  tmp.lerp(defaultFocus, 0.5);
  camLook.lerp(tmp, k);
  // Eye level a few metres above where the fliers stand (a rooftop, or the beach).
  camTarget.set(anchorX + (cx - anchorX) * 0.5, world3d.standHeight + 6 + (back - minBack) * 0.15, back);
  camPos.lerp(camTarget, k);
  camera.position.copy(camPos);
  camera.lookAt(camLook);
}

// ---------------- Events -> banners and sounds ----------------
function nameOf(id) {
  const p = getPlayer(currentView() || { players: [] }, id);
  return p ? p.name : 'Someone';
}

function handleEvents(events) {
  for (const e of events) {
    switch (e.type) {
      case 'countdown':
        $('end').hidden = true;
        hud.banner(String(e.value), '', 0.9);
        audio.beep(false);
        break;
      case 'start':
        $('end').hidden = true;
        hud.banner('Fly!', 'good', 1);
        audio.beep(true);
        break;
      case 'cut': {
        views.burst(e.x, e.y);
        if (e.cutterId === localId) {
          hud.banner(`Bo kata! +${e.points}`, 'good', 1.8);
          audio.cut();
          navigator.vibrate?.([40, 40, 80]);
        } else if (e.victimId === localId) {
          hud.banner(e.cutterId ? `${nameOf(e.cutterId)} cut your line!` : 'Your line was cut!', 'bad', 1.8);
          audio.lost();
          navigator.vibrate?.(200);
        } else {
          hud.banner(e.cutterId ? `${nameOf(e.cutterId)} cut ${nameOf(e.victimId)}` : `${nameOf(e.victimId)} was cut`, 'small', 1.2);
          audio.otherCut();
        }
        break;
      }
      case 'lost':
        if (e.playerId === localId && e.reason === 'crash') {
          hud.banner('Kite crashed!', 'bad', 1.6);
          audio.lost();
        }
        break;
      case 'loot':
        if (e.playerId === localId) {
          hud.banner(`Looted! +${e.points}`, 'good small', 1.2);
          audio.loot();
        }
        break;
      case 'roundEnd':
        showResults(e);
        break;
    }
  }
}

const fmtTime = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
let resultsShownAt = 0;

function showResults(e) {
  const winner = e.standings[0];
  const lastName = e.lastKiteId === localId ? 'You were' : `${e.standings.find((p) => p.id === e.lastKiteId)?.name ?? 'Someone'} was`;
  $('end-title').textContent = winner.id === localId ? 'You won the round!' : `${winner.name} wins the round`;
  let sub = '';
  if (e.reason === 'lastKite') {
    const left = e.secondsLeft > 0 ? ` with ${fmtTime(e.secondsLeft)} to spare` : '';
    sub = e.lastKiteId ? `${lastName} the last kite flying${left} (+100)` : 'No kites left flying';
    hud.banner(e.lastKiteId ? `${e.lastKiteId === localId ? 'You are' : lastName.replace(/ was$/, ' is')} the last kite flying!` : 'No kites left!', 'good small', 2);
  } else {
    hud.banner("Time's up!", 'small', 1.5);
  }
  $('end-sub').textContent = sub;
  $('results').replaceChildren(...e.standings.map((p, i) => {
    const li = document.createElement('li');
    if (p.id === localId) li.className = 'me';
    const cell = (cls, text) => { const s = document.createElement('span'); s.className = cls; if (text !== undefined) s.textContent = text; return s; };
    const dot = cell('dot');
    dot.style.background = p.color;
    const name = cell('name', p.name);
    if (p.isBot) name.append(' ', cell('tag', 'bot'));
    if (p.id === e.lastKiteId) name.append(' ', cell('badge', 'last kite'));
    const pts = document.createElement('b');
    pts.textContent = p.score;
    li.append(cell('rank', i + 1), dot, name, cell('cuts', `${p.cuts} cuts`), pts);
    return li;
  }));
  $('again').hidden = mode !== 'practice';
  resultsShownAt = performance.now();
  setTimeout(() => { if (mode !== 'lobby' && currentView()?.phase === 'ended') $('end').hidden = false; }, 1800);
}

// ---------------- Frame loop ----------------
let acc = 0;
let last = performance.now();
let vibrateCooldown = 0;
let debugPaused = false;

function stepLocalWorld(w, playerInput, onEvents) {
  const inputs = new Map();
  for (const p of w.players) inputs.set(p.id, p.isBot ? botInput(w, p, CONFIG.step) : playerInput);
  const events = step(w, inputs, CONFIG.step);
  if (onEvents) onEvents(events);
}

function frame(now) {
  requestAnimationFrame(frame);
  if (debugPaused) { last = now; return; }
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const t = now / 1000;

  acc += dt;
  while (acc >= CONFIG.step) {
    if (mode === 'online') net?.stepLocal(input.read());
    else if (mode === 'practice') stepLocalWorld(world, input.read(), handleEvents);
    else stepLocalWorld(attract, null);
    acc -= CONFIG.step;
  }

  const w = currentView();
  updateScene(t);
  if (w) {
    syncRoster(w);
    updateCamera(w, dt);
    views.update(w, dt, t, camera);
  }

  if (w && mode !== 'lobby') {
    markers.update(w, camera, skyGroup);
    hud.update(w, dt);
    const me = getPlayer(w, localId);
    const flying = me && me.alive && me.kite;
    const grinding = !!(flying && me.contact);
    audio.update({ speed: flying ? Math.hypot(me.kite.vel.x, me.kite.vel.y) : 0, grinding });
    vibrateCooldown -= dt;
    if (grinding && vibrateCooldown <= 0) {
      navigator.vibrate?.(25);
      vibrateCooldown = 0.25;
    }
    if (mode === 'online') {
      // Between rounds: count down to the next one on the results card.
      $('end-next').textContent = w.phase === 'ended' ? 'Next round starts in a few seconds…' : '';
      $('ping').textContent = net && net.rtt ? `${Math.round(net.rtt)} ms` : '';
      if (w.phase !== 'ended' && !$('end').hidden && performance.now() - resultsShownAt > 2000) $('end').hidden = true;
    }
  }
  renderer.render(scene, camera);
}
requestAnimationFrame(frame);
setMode('lobby');

// Handy for debugging in the console: __basant.advance(5, { tug: true }) runs 5 game seconds instantly (practice).
window.__basant = {
  get world() { return currentView(); },
  get net() { return net; },
  get mode() { return mode; },
  pause(on = true) { debugPaused = on; },
  theme(id) { useTheme(id); },
  peek(from, at) {
    camera.position.set(...from);
    camera.lookAt(...at);
    renderer.render(scene, camera);
  },
  kiteWorldPos(id = currentLocalId()) {
    const p = getPlayer(currentView(), id);
    if (!p || !p.alive || !p.kite) return null;
    return skyGroup.localToWorld(new THREE.Vector3(p.kite.pos.x, p.kite.pos.y, 0)).toArray();
  },
  // Runs game time instantly. In online mode the server keeps its own clock, so this only renders.
  advance(seconds, playerInput = null) {
    const n = Math.round(seconds / CONFIG.step);
    for (let i = 0; i < n; i++) {
      if (mode === 'practice') stepLocalWorld(world, playerInput || input.read(), handleEvents);
      else if (mode === 'lobby') stepLocalWorld(attract, null);
      const w = currentView();
      if (!w) break;
      syncRoster(w);
      updateCamera(w, CONFIG.step);
      views.update(w, CONFIG.step, w.time, camera);
    }
    const w = currentView();
    if (w && mode !== 'lobby') { hud.update(w, seconds); markers.update(w, camera, skyGroup); }
    renderer.render(scene, camera);
    return w && { phase: w.phase, roundTime: w.roundTime };
  },
};
