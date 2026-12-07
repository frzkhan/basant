// One location = one room: up to 20 kites, an authoritative sim, bots to keep it lively.
import { CONFIG } from '../src/sim/config.js';
import { createWorld, step, addPlayer, removePlayer, resetRound, getPlayer } from '../src/sim/world.js';
import { botInput } from '../src/sim/bot.js';
import {
  SEATS, MIN_KITES, SNAPSHOT_EVERY, INPUT_STALE_MS, SEAT_COLORS, seatAnchor, encodeSnapshot, decodeInput,
} from '../src/net/protocol.js';

const BOT_NAMES = ['Bilal', 'Noor', 'Sheru', 'Pari', 'Kaka', 'Guddu', 'Rani', 'Chotu', 'Zoya', 'Munna', 'Tara', 'Raju'];
const NEUTRAL = { tug: false, release: false, steer: 0 };
const MAX_QUEUE = 16; // inputs buffered per player (~270 ms); older ones are dropped
const MAX_BATCH = 16; // inputs per message (clients send 3 at a time)

export class LocationRoom {
  /**
   * @param {{id:string,name:string}} location
   * @param {{ store?: any, roundSeconds?: number, resultsSeconds?: number, countdownSeconds?: number, log?: Function }} opts
   */
  constructor(location, opts = {}) {
    this.location = location;
    this.store = opts.store;
    this.log = opts.log || (() => {});
    this.roundSeconds = opts.roundSeconds ?? CONFIG.roundSeconds;
    this.resultsSeconds = opts.resultsSeconds ?? 10;
    this.countdownSeconds = opts.countdownSeconds ?? 5;
    this.clients = new Map(); // playerId -> { send, queue, input, ack, lastInputAt }
    this.world = null;
    this.tick = 0;
    this.resultsTimer = 0;
    this.botSerial = 0;
  }

  get humans() { return this.clients.size; }
  get bots() { return this.world ? this.world.players.filter((p) => p.isBot).length : 0; }
  get full() { return this.humans >= SEATS; }

  info() {
    return {
      id: this.location.id, name: this.location.name, blurb: this.location.blurb,
      humans: this.humans, bots: this.bots, seats: SEATS,
      phase: this.world ? this.world.phase : 'idle',
    };
  }

  /** A human takes a seat. `send(obj)` delivers a message to them. Returns false if the room is full. */
  join(player, send) {
    if (this.full) return false;
    if (!this.world) {
      this.world = createWorld({ roundSeconds: this.roundSeconds, countdownSeconds: this.countdownSeconds });
    }
    // A human replaces a spare bot: always when seats run out, otherwise if the bot isn't mid-flight.
    const spare = this.bots > Math.max(0, MIN_KITES - (this.humans + 1));
    if (this.world.players.length >= SEATS) this.dropBot();
    else if (spare) this.dropBot({ onlyGrounded: this.world.phase === 'playing' });
    const seat = this.freeSeat();
    addPlayer(this.world, {
      id: player.id, name: player.name, seat, color: SEAT_COLORS[seat], anchorX: seatAnchor(seat),
    });
    this.clients.set(player.id, { send, queue: [], input: NEUTRAL, ack: 0, lastInputAt: Date.now() });
    this.balanceBots();
    send({ t: 'welcome', id: player.id, location: { id: this.location.id, name: this.location.name }, roundSeconds: this.roundSeconds, step: CONFIG.step });
    this.broadcastRoster();
    this.log(`${player.name} joined ${this.location.id} (seat ${seat}, ${this.humans} humans)`);
    return true;
  }

  leave(playerId) {
    if (!this.clients.delete(playerId)) return;
    removePlayer(this.world, playerId);
    this.log(`${playerId.slice(0, 8)} left ${this.location.id} (${this.humans} humans)`);
    if (this.humans === 0) {
      this.world = null; // nobody watching: stop simulating until someone comes back
      return;
    }
    this.balanceBots();
    this.broadcastRoster();
  }

  /** Inputs arrive one per client sim step, tagged with a sequence number. */
  input(playerId, seq, bits, steer) {
    const c = this.clients.get(playerId);
    if (!c || !Number.isInteger(seq) || seq <= c.ack) return;
    c.lastInputAt = Date.now();
    c.queue.push({ seq, input: decodeInput(bits, steer) });
    if (c.queue.length > MAX_QUEUE) c.queue.splice(0, c.queue.length - MAX_QUEUE);
  }

  /** Several inputs in one message: [[seq, bits, steer], ...]. Cuts messages per player from 60/s to 20/s. */
  inputBatch(playerId, batch) {
    if (!Array.isArray(batch) || batch.length > MAX_BATCH) return;
    for (const e of batch) if (Array.isArray(e)) this.input(playerId, e[0], e[1] | 0, e[2]);
  }

  update(dt) {
    if (!this.world) return;
    const w = this.world;
    const now = Date.now();

    const inputs = new Map();
    for (const p of w.players) {
      if (p.isBot) { inputs.set(p.id, botInput(w, p, dt)); continue; }
      const c = this.clients.get(p.id);
      // One queued input per step keeps the server in lock-step with the client's prediction.
      const next = c.queue.shift();
      if (next) { c.input = next.input; c.ack = next.seq; }
      else if (now - c.lastInputAt > INPUT_STALE_MS) c.input = NEUTRAL; // tab hidden or connection stalled
      inputs.set(p.id, c.input);
    }

    const events = step(w, inputs, dt);
    if (events.length) this.broadcast({ t: 'ev', e: events });
    for (const e of events) if (e.type === 'roundEnd') this.finishRound(e);

    if (w.phase === 'ended') {
      this.resultsTimer -= dt;
      if (this.resultsTimer <= 0) {
        resetRound(w, { countdownSeconds: this.countdownSeconds });
        this.balanceBots(true);
        this.broadcastRoster();
      }
    }

    if (++this.tick % SNAPSHOT_EVERY === 0) this.sendSnapshots();
  }

  finishRound(e) {
    this.resultsTimer = this.resultsSeconds;
    const rows = this.world.players
      .filter((p) => !p.isBot && this.clients.has(p.id))
      .map((p) => ({ playerId: p.id, points: p.score, cuts: p.cuts, won: p.id === e.winnerId }));
    if (rows.length && this.store) {
      // Saved in the background: a slow or unreachable database never stalls the game.
      this.store.recordRound(this.location.id, rows).catch((err) => this.log(`could not save round: ${err.message}`));
    }
    this.log(`round over in ${this.location.id}: ${e.reason}, winner ${e.standings[0]?.name}`);
  }

  sendSnapshots() {
    // Encode once; only the input ack differs per client.
    const body = JSON.stringify(encodeSnapshot(this.world));
    for (const c of this.clients.values()) c.send(`{"t":"s","ack":${c.ack},${body.slice(1)}`);
  }

  broadcast(msg) {
    const text = JSON.stringify(msg);
    for (const c of this.clients.values()) c.send(text);
  }

  broadcastRoster() {
    this.broadcast({
      t: 'roster',
      players: this.world.players.map((p) => ({ id: p.id, name: p.name, color: p.color, seat: p.seat, isBot: p.isBot, spinDir: p.spinDir })),
    });
  }

  freeSeat() {
    const taken = new Set(this.world.players.map((p) => p.seat));
    for (let s = 0; s < SEATS; s++) if (!taken.has(s)) return s;
    return -1;
  }

  dropBot({ onlyGrounded = false } = {}) {
    // Prefer a bot that isn't flying right now, so nobody sees a kite vanish mid-air.
    const bots = this.world.players.filter((p) => p.isBot);
    const bot = bots.find((b) => !b.alive) || (onlyGrounded ? null : bots[bots.length - 1]);
    if (bot) removePlayer(this.world, bot.id);
  }

  /** Keep at least MIN_KITES kites in the sky. Extra bots leave between rounds (or straight away if `now`). */
  balanceBots(now = false) {
    const w = this.world;
    const want = Math.max(0, MIN_KITES - this.humans);
    while (this.bots < want && w.players.length < SEATS) {
      const seat = this.freeSeat();
      const n = this.botSerial++;
      addPlayer(w, {
        id: `bot-${n}`, name: BOT_NAMES[n % BOT_NAMES.length], seat, color: SEAT_COLORS[seat], anchorX: seatAnchor(seat),
        isBot: true, skill: 0.35 + Math.random() * 0.35,
      });
    }
    if (now || w.phase === 'countdown') while (this.bots > want) this.dropBot();
  }
}

export { getPlayer };
