// Shared by the server and the browser: seats, colours, names and the wire format.

export const SERVER_PORT = 2567;
export const SEATS = 20; // kites per location
export const MIN_KITES = 6; // bots top a location up to this many kites
export const SNAPSHOT_EVERY = 3; // sim steps per snapshot (60 Hz sim -> 20 Hz snapshots)
export const INPUT_STALE_MS = 1000; // no input for this long -> treat the player as hands-off

// Seat 0 is the middle rooftop; the rest alternate left and right, 34 m apart,
// so filling seats in order keeps everyone close to the centre of the fight.
export function seatAnchor(seat) {
  if (seat === 0) return 0;
  return (seat % 2 ? -1 : 1) * 34 * Math.ceil(seat / 2);
}

export const SEAT_COLORS = [
  '#e63946', '#2a9d8f', '#f4a261', '#7b2cbf', '#118ab2', '#ffb703', '#f72585', '#06d6a0', '#8338ec', '#fb5607',
  '#3a86ff', '#ff006e', '#8ac926', '#ff595e', '#1982c4', '#6a4c93', '#ffca3a', '#c1121f', '#00b4d8', '#b5179e',
];

/** Trim a player-chosen nickname to something safe to show other people. */
export function cleanName(raw) {
  const s = String(raw ?? '')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N} _.'-]/gu, '') // letters, digits and a little punctuation only
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16);
  return s.length >= 2 ? s : '';
}

export function safeColor(c) {
  return /^#[0-9a-f]{6}$/i.test(c) ? c : '#999999';
}

// ---- Snapshot encoding: compact arrays, numbers rounded to keep messages small. ----
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;

const F_TAUT = 1, F_TUG = 2, F_RELEASE = 4, F_INVULN = 8, F_ALIVE = 16, F_PULL_MOVE = 32;

export function encodeInput(input) {
  return (input.tug ? 1 : 0) | (input.release ? 2 : 0);
}
export function decodeInput(bits, steer) {
  const s = Number(steer);
  return { tug: !!(bits & 1), release: !!(bits & 2) && !(bits & 1), steer: Number.isFinite(s) ? Math.max(-1, Math.min(1, s)) : 0 };
}

/** Everything that changes every step. Names/colours travel separately in the roster message. */
export function encodeSnapshot(world) {
  return {
    time: r3(world.time),
    round: world.round,
    phase: world.phase,
    phaseTime: r2(world.phaseTime),
    roundTime: r2(world.roundTime),
    wind: r3(world.wind.x),
    p: world.players.map((p) => {
      const k = p.kite;
      let f = 0;
      if (p.taut) f |= F_TAUT;
      if (p.input.tug) f |= F_TUG;
      if (p.input.release) f |= F_RELEASE;
      if (p.invuln > 0) f |= F_INVULN;
      if (p.alive) f |= F_ALIVE;
      if (p.contact && p.contact.goodMove === 'pull') f |= F_PULL_MOVE;
      return [
        p.id, f,
        k ? r2(k.pos.x) : 0, k ? r2(k.pos.y) : 0, k ? r2(k.vel.x) : 0, k ? r2(k.vel.y) : 0, k ? r3(k.heading) : 0,
        r2(p.lineLen), r2(p.health), r2(p.invuln), p.score, p.lives, p.cuts, r2(p.respawnTimer),
        p.contact ? p.contact.withId : '',
      ];
    }),
    lk: world.looseKites.map((l) => [l.id, l.ownerId, r2(l.pos.x), r2(l.pos.y), r2(l.heading), l.color]),
    c: world.contacts.map((c) => [r2(c.x), r2(c.y)]),
  };
}

/** Back to the shapes the renderer and HUD already understand. */
export function decodePlayer(a) {
  const [id, f, x, y, vx, vy, heading, lineLen, health, invuln, score, lives, cuts, respawnTimer, withId] = a;
  const alive = !!(f & F_ALIVE);
  return {
    id,
    alive,
    kite: alive ? { pos: { x, y }, vel: { x: vx, y: vy }, heading } : null,
    lineLen, health, invuln, score, lives, cuts, respawnTimer,
    taut: !!(f & F_TAUT),
    input: { tug: !!(f & F_TUG), release: !!(f & F_RELEASE), steer: 0 },
    contact: withId ? { withId, goodMove: f & F_PULL_MOVE ? 'pull' : 'release' } : null,
  };
}
