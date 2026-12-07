// One Durable Object per location: the same LocationRoom the Node server runs, fed by WebSockets.
//
// Cloudflare bills a Durable Object for the time it stays awake and for every incoming message, so:
// - the game loop only runs while someone is connected and sending (it pauses after IDLE_PAUSE_MS of silence);
// - a player who hasn't touched the controls for IDLE_KICK_MS is sent back to the lobby;
// - clients send their inputs 3 steps at a time.
import { DurableObject } from 'cloudflare:workers';
import { CONFIG } from '../src/sim/config.js';
import { LocationRoom } from '../server/room.js';
import { LOCATIONS } from '../server/locations.js';
import { workerStore } from './store.js';

const MAX_MESSAGE = 4096;
const HELLO_TIMEOUT_MS = 5000;
const IDLE_PAUSE_MS = 5000; // nobody has sent anything: stop simulating until they do
const IDLE_KICK_MS = 3 * 60_000; // one player hasn't steered or pulled for this long
const REPORT_MS = 30_000;

export class RoomDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    this.conns = new Map(); // playerId -> { ws, lastInputAt }
    this.loop = null;
    this.lastMessageAt = 0;
    this.lastReportAt = 0;
    this.quiet = env.QUIET === '1';
  }

  log(...a) { if (!this.quiet) console.log(...a); }

  async ensureRoom(locationId) {
    if (this.room) return this.room;
    const store = await workerStore(this.env, { log: (m) => this.log(m), serialize: true });
    if (this.room) return this.room; // another connection set it up while we waited
    const location = LOCATIONS.find((l) => l.id === locationId);
    const num = (v, d) => Number(this.env[v]) || d;
    this.room = new LocationRoom(location, {
      store,
      log: (m) => this.log(m),
      roundSeconds: num('ROUND_SECONDS', CONFIG.roundSeconds),
      resultsSeconds: num('RESULTS_SECONDS', 10),
      countdownSeconds: num('COUNTDOWN_SECONDS', 5),
    });
    return this.room;
  }

  get lobby() { return this.env.LOBBY.get(this.env.LOBBY.idFromName('lobby')); }

  /** Tell the lobby how busy this room is. Never let a lobby hiccup break the game. */
  async report(extra) {
    this.lastReportAt = Date.now();
    try { return await this.lobby.update(this.room.location.id, this.room.info(), extra); }
    catch (err) { this.log(`lobby report failed: ${err.message}`); return null; }
  }

  async fetch(request) {
    const room = await this.ensureRoom(request.headers.get('x-basant-location'));
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    this.handle(ws, room);
    return new Response(null, { status: 101, webSocket: client });
  }

  handle(ws, room) {
    let player = null;
    let greeting = false;
    const send = (msg) => { try { ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)); } catch {} };
    const close = (code, reason) => { try { ws.close(code, reason); } catch {} };
    const helloTimer = setTimeout(() => close(4000, 'no hello'), HELLO_TIMEOUT_MS);

    ws.addEventListener('message', async ({ data }) => {
      if (typeof data !== 'string' || data.length > MAX_MESSAGE) return;
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      this.lastMessageAt = Date.now();

      if (!player) {
        if (msg.t !== 'hello' || greeting) return;
        greeting = true;
        clearTimeout(helloTimer);
        let found;
        try { found = await room.store.playerByToken(msg.token); }
        catch (err) { this.log(`hello lookup failed: ${err.message}`); send({ t: 'error', reason: 'unavailable' }); close(4005, 'unavailable'); return; }
        if (ws.readyState !== WebSocket.READY_STATE_OPEN) return;
        if (!found) { send({ t: 'error', reason: 'auth' }); close(4001, 'auth'); return; }
        this.kick(found.id); // the same player in another tab here: the newer tab takes over
        if (!room.join(found, send)) { send({ t: 'error', reason: 'full' }); close(4004, 'full'); return; }
        player = found;
        this.conns.set(found.id, { ws, lastInputAt: Date.now() });
        this.startLoop();
        // ...or in another location: that room lets them go.
        const prev = await this.report({ claim: found.id });
        if (prev) {
          try { await this.env.ROOMS.get(this.env.ROOMS.idFromName(prev)).kick(found.id); }
          catch (err) { this.log(`could not free ${prev} seat: ${err.message}`); }
        }
        return;
      }
      const conn = this.conns.get(player.id);
      if (conn?.ws !== ws) return; // replaced by a newer tab
      if (msg.t === 'i') {
        conn.lastInputAt = Date.now();
        if (msg.b) room.inputBatch(player.id, msg.b);
        else room.input(player.id, msg.s, msg.k | 0, msg.st);
      } else if (msg.t === 'ping') send({ t: 'pong', c: msg.c });
    });

    const gone = () => {
      clearTimeout(helloTimer);
      if (!player || this.conns.get(player.id)?.ws !== ws) return;
      this.conns.delete(player.id);
      room.leave(player.id);
      if (!this.conns.size) this.stopLoop();
      this.report({ release: player.id });
    };
    ws.addEventListener('close', gone);
    ws.addEventListener('error', gone);
  }

  /** Called by another room when this player joined there, and when the same player connects twice here. */
  kick(playerId, reason = 'replaced') {
    const conn = this.conns.get(playerId);
    if (!conn) return false;
    this.conns.delete(playerId);
    this.room.leave(playerId);
    try { conn.ws.send(JSON.stringify({ t: 'error', reason })); conn.ws.close(4003, reason); } catch {}
    if (!this.conns.size) this.stopLoop();
    this.report();
    return true;
  }

  startLoop() {
    if (this.loop) return;
    let last = Date.now();
    let acc = 0;
    this.loop = setInterval(() => {
      const now = Date.now();
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;
      if (now - this.lastMessageAt > IDLE_PAUSE_MS) return; // everyone's tab is hidden: wait for them
      acc += dt;
      while (acc >= CONFIG.step) { this.room.update(CONFIG.step); acc -= CONFIG.step; }
      for (const [id, c] of this.conns) {
        if (now - c.lastInputAt > IDLE_KICK_MS) {
          this.log(`${id.slice(0, 8)} idle in ${this.room.location.id}`);
          this.kick(id, 'idle');
        }
      }
      if (this.loop && now - this.lastReportAt > REPORT_MS) this.report();
    }, 16);
  }

  stopLoop() {
    clearInterval(this.loop);
    this.loop = null;
  }
}
