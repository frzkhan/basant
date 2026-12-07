// Online play, client side. No DOM here: the same code runs in the browser and in headless tests.
//
// - Your own kite is predicted: every local step runs the real sim physics (stepKite) with your input,
//   and each snapshot is reconciled by replaying the inputs the server hasn't processed yet.
// - Everyone else is drawn ~100 ms in the past, interpolated between snapshots.
import { CONFIG } from '../sim/config.js';
import { stepKite } from '../sim/world.js';
import { wrapAngle } from '../sim/math.js';
import { decodePlayer, encodeInput, seatAnchor, safeColor } from './protocol.js';

const INTERP_DELAY = 0.1; // seconds behind the server that other kites are drawn
const BUFFER_SECONDS = 1;
const SNAP_ERROR = 12; // metres: beyond this, a correction snaps instead of easing
const ERROR_DECAY = 12; // 1/s: how fast prediction corrections are eased out
const SEND_EVERY = 3; // steps per input message: 20 messages/s instead of 60 (Cloudflare bills per message)

const nowSec = () => performance.now() / 1000;
const lerp = (a, b, t) => a + (b - a) * t;

export class NetClient {
  /**
   * @param {{ url: string, token: string, location: string, lag?: number, WebSocketImpl?: any }} opts
   *   url: the server's ws:// or wss:// address (the location is added as ?location=, so the Cloudflare
   *        Worker can route the connection to that location's room).
   *   lag: extra milliseconds of round-trip delay, for testing how prediction copes with a real network.
   */
  constructor({ url, token, location, lag = 0, WebSocketImpl = globalThis.WebSocket }) {
    Object.assign(this, { url, token, locationId: location, lag, WebSocketImpl });
    this.id = null;
    this.location = null;
    this.roundSeconds = CONFIG.roundSeconds;
    this.roster = new Map();
    this.rosterVersion = 0;
    this.snaps = [];
    this.latest = null;
    this.offset = null; // server time minus local time
    this.seq = 0;
    this.pending = [];
    this.outbox = []; // inputs not sent yet
    this.pred = null; // predicted state of your own kite
    this.predWorld = { time: 0, wind: { x: 0 } };
    this.err = { x: 0, y: 0 }; // render-only correction being eased out
    this.rtt = 0;
    this.stats = { corrections: 0, snaps: 0, maxError: 0, lastError: 0 };
    this.onEvents = () => {};
    this.onClose = () => {};
    this.onRoster = () => {};
  }

  connect() {
    return new Promise((resolve, reject) => {
      const url = `${this.url.replace(/\/+$/, '')}/ws?location=${encodeURIComponent(this.locationId)}`;
      const ws = new this.WebSocketImpl(url);
      this.ws = ws;
      let welcomed = false;
      ws.onopen = () => this.send({ t: 'hello', token: this.token, location: this.locationId });
      ws.onmessage = (ev) => this.delayed(() => {
        const msg = JSON.parse(ev.data);
        if (msg.t === 'welcome') {
          welcomed = true;
          this.id = msg.id;
          this.location = msg.location;
          this.roundSeconds = msg.roundSeconds;
          this.pingTimer = setInterval(() => this.send({ t: 'ping', c: performance.now() }), 2000);
          resolve(this);
        } else if (msg.t === 'error') {
          this.errorReason = msg.reason;
          if (!welcomed) reject(new Error(msg.reason));
        } else this.handle(msg);
      });
      ws.onclose = () => {
        clearInterval(this.pingTimer);
        if (!welcomed) reject(new Error(this.errorReason || 'unreachable'));
        else this.onClose(this.errorReason || 'disconnected');
      };
    });
  }

  close() {
    clearInterval(this.pingTimer);
    this.onClose = () => {};
    this.ws?.close();
  }

  send(msg) {
    const text = JSON.stringify(msg);
    this.delayed(() => { if (this.ws.readyState === 1) this.ws.send(text); });
  }

  // Half the test lag on the way out, half on the way back.
  delayed(fn) {
    if (this.lag > 0) setTimeout(fn, this.lag / 2);
    else fn();
  }

  handle(msg) {
    switch (msg.t) {
      case 's': return this.onSnapshot(msg);
      case 'ev': return this.onEvents(msg.e);
      case 'roster':
        this.roster = new Map(msg.players.map((p) => [p.id, {
          id: p.id, name: String(p.name), color: safeColor(p.color), seat: p.seat, isBot: !!p.isBot,
          spinDir: p.spinDir, anchor: { x: seatAnchor(p.seat), y: 0 },
        }]));
        this.rosterVersion++;
        this.onRoster(this.roster);
        return;
      case 'pong': this.rtt = performance.now() - msg.c; return;
    }
  }

  onSnapshot(msg) {
    const snap = {
      time: msg.time, round: msg.round, phase: msg.phase, phaseTime: msg.phaseTime, roundTime: msg.roundTime,
      wind: msg.wind, ack: msg.ack,
      players: new Map(msg.p.map((a) => { const d = decodePlayer(a); return [d.id, d]; })),
      loose: new Map(msg.lk.map(([id, ownerId, x, y, heading, color]) => [id, { id, ownerId, pos: { x, y }, heading, color: safeColor(color) }])),
      contacts: msg.c.map(([x, y]) => ({ x, y })),
    };
    this.stats.snaps++;
    const sample = snap.time - nowSec();
    this.offset = this.offset === null || Math.abs(sample - this.offset) > 1 ? sample : this.offset + (sample - this.offset) * 0.05;
    this.latest = snap;
    this.snaps.push(snap);
    while (this.snaps.length > 2 && this.snaps[0].time < snap.time - BUFFER_SECONDS) this.snaps.shift();
    this.reconcile(snap);
  }

  /** Rewind your kite to the server's state, then replay the inputs it hasn't seen yet. */
  reconcile(snap) {
    this.pending = this.pending.filter((i) => i.seq > snap.ack);
    const me = snap.players.get(this.id);
    const info = this.roster.get(this.id);
    if (!me || !info || !me.alive || snap.phase !== 'playing') { this.pred = null; return; }

    const before = this.pred ? { x: this.pred.kite.pos.x + this.err.x, y: this.pred.kite.pos.y + this.err.y } : null;
    this.pred = {
      anchor: info.anchor,
      kite: { pos: { ...me.kite.pos }, vel: { ...me.kite.vel }, heading: me.kite.heading, spinDir: info.spinDir },
      lineLen: me.lineLen, invuln: me.invuln, taut: me.taut, feed: 0, input: me.input,
    };
    this.predWorld.time = snap.time;
    this.predWorld.wind.x = snap.wind;
    for (const { input } of this.pending) {
      this.predWorld.time += CONFIG.step;
      stepKite(this.predWorld, this.pred, input, CONFIG.step);
    }

    if (before) {
      const ex = before.x - this.pred.kite.pos.x, ey = before.y - this.pred.kite.pos.y;
      const e = Math.hypot(ex, ey);
      this.stats.lastError = e;
      this.stats.maxError = Math.max(this.stats.maxError, e);
      if (e > 0.05) this.stats.corrections++;
      if (e > SNAP_ERROR) this.err = { x: 0, y: 0 };
      else this.err = { x: ex, y: ey };
    } else this.err = { x: 0, y: 0 };
  }

  /** Call once per local sim step with this step's input. Sends it and advances your predicted kite. */
  stepLocal(input, dt = CONFIG.step) {
    if (!this.latest) return;
    const seq = ++this.seq;
    this.outbox.push([seq, encodeInput(input), Math.round((input.steer || 0) * 100) / 100]);
    if (this.outbox.length >= SEND_EVERY) {
      if (this.ws.readyState === 1) this.send({ t: 'i', b: this.outbox });
      this.outbox = [];
    }
    this.pending.push({ seq, input: { tug: !!input.tug, release: !!input.release && !input.tug, steer: input.steer || 0 } });
    if (this.pending.length > 240) this.pending.shift();
    if (this.pred) {
      this.predWorld.time += dt;
      stepKite(this.predWorld, this.pred, input, dt);
    }
    const k = 1 - Math.exp(-ERROR_DECAY * dt);
    this.err.x -= this.err.x * k;
    this.err.y -= this.err.y * k;
  }

  /** A world-shaped object for the renderer, HUD and camera. */
  view(now = nowSec()) {
    const L = this.latest;
    if (!L) return null;
    const rt = now + this.offset - INTERP_DELAY;
    let a = null, b = null;
    for (let i = this.snaps.length - 1; i >= 0; i--) {
      if (this.snaps[i].time <= rt) { a = this.snaps[i]; b = this.snaps[i + 1] || null; break; }
    }
    if (!a) a = this.snaps[0];
    const t = b ? Math.min(1, (rt - a.time) / (b.time - a.time || 1)) : 0;

    const players = [];
    for (const [id, s] of L.players) {
      const info = this.roster.get(id);
      if (!info) continue;
      const p = {
        ...s, name: info.name, color: info.color, seat: info.seat, isBot: info.isBot, anchor: info.anchor,
        respawnTimer: s.respawnTimer,
      };
      if (s.alive) {
        if (id === this.id && this.pred) {
          const k = this.pred.kite;
          p.kite = { pos: { x: k.pos.x + this.err.x, y: k.pos.y + this.err.y }, vel: k.vel, heading: k.heading };
          p.lineLen = this.pred.lineLen;
          p.taut = this.pred.taut;
          p.input = this.pred.input;
        } else {
          const pa = a.players.get(id), pb = b && b.players.get(id);
          if (pa && pa.alive && pb && pb.alive) {
            p.kite = {
              pos: { x: lerp(pa.kite.pos.x, pb.kite.pos.x, t), y: lerp(pa.kite.pos.y, pb.kite.pos.y, t) },
              vel: pb.kite.vel,
              heading: pa.kite.heading + wrapAngle(pb.kite.heading - pa.kite.heading) * t,
            };
            p.lineLen = lerp(pa.lineLen, pb.lineLen, t);
            p.taut = pb.taut;
            p.input = pb.input;
          }
        }
      }
      players.push(p);
    }

    const looseKites = [];
    for (const [id, l] of L.loose) {
      const la = a.loose.get(id), lb = b && b.loose.get(id);
      if (la && lb) looseKites.push({ ...l, pos: { x: lerp(la.pos.x, lb.pos.x, t), y: lerp(la.pos.y, lb.pos.y, t) }, heading: la.heading + wrapAngle(lb.heading - la.heading) * t });
      else looseKites.push(l);
    }

    return {
      online: true,
      time: L.time,
      round: L.round,
      phase: L.phase,
      phaseTime: L.phaseTime,
      roundTime: L.roundTime,
      roundSeconds: this.roundSeconds,
      wind: { x: L.wind },
      players,
      looseKites,
      contacts: L.contacts,
    };
  }
}
