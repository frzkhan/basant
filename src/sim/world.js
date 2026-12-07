// Pure game simulation: no rendering, no DOM. Designed to run unchanged on a server later.
import { CONFIG } from './config.js';
import { clamp, wrapAngle, segmentIntersect, pointSegmentDistance } from './math.js';

function makePlayer(p, rng) {
  return {
    id: p.id,
    name: p.name,
    color: p.color,
    seat: p.seat ?? 0,
    isBot: !!p.isBot,
    skill: p.skill ?? 0.5,
    anchor: { x: p.anchorX, y: 0 },
    score: 0,
    cuts: 0,
    loots: 0,
    lives: CONFIG.livesPerRound,
    alive: false,
    respawnTimer: 0,
    kite: null,
    lineLen: CONFIG.line.startLength,
    health: CONFIG.line.maxHealth,
    sinceContact: 99,
    invuln: 0,
    feed: 0,
    taut: false,
    input: { tug: false, release: false, steer: 0 },
    contact: null, // { withId, goodMove: 'pull'|'release', x, y }
    spinDir: p.spinDir ?? (rng() < 0.5 ? 1 : -1),
  };
}

/**
 * @param {{ players?: Array<{id:string,name:string,color:string,anchorX:number,seat?:number,isBot?:boolean,skill?:number}>,
 *           roundSeconds?: number, countdownSeconds?: number, rng?: () => number }} opts
 */
export function createWorld({ players = [], roundSeconds = CONFIG.roundSeconds, countdownSeconds = CONFIG.countdownSeconds, rng = Math.random }) {
  return {
    rng,
    time: 0,
    round: 1,
    roundSeconds,
    phase: 'countdown', // countdown -> playing -> ended
    phaseTime: countdownSeconds,
    roundTime: roundSeconds,
    wind: { x: CONFIG.wind.startX, targetX: CONFIG.wind.startX, shiftTimer: CONFIG.wind.shiftEverySeconds },
    players: players.map((p) => makePlayer(p, rng)),
    looseKites: [],
    contacts: [],
    nextLooseId: 1,
    winnerId: null,
    endReason: null,
    lastKiteId: null,
  };
}

/** Add a player to a running world. Mid-round joiners get a full set of kites, launching shortly. */
export function addPlayer(world, spec) {
  const p = makePlayer(spec, world.rng);
  if (world.phase === 'playing') p.respawnTimer = 1.5;
  world.players.push(p);
  return p;
}

/** Remove a player (left the room). Their points for this round go with them. */
export function removePlayer(world, id) {
  world.players = world.players.filter((p) => p.id !== id);
  world.contacts = world.contacts.filter((c) => c.a !== id && c.b !== id);
  for (const p of world.players) if (p.contact && p.contact.withId === id) p.contact = null;
}

/** Start the next round in the same world: scores and kites reset, everyone keeps their seat. */
export function resetRound(world, { countdownSeconds = CONFIG.countdownSeconds } = {}) {
  world.round += 1;
  world.phase = 'countdown';
  world.phaseTime = countdownSeconds;
  world.roundTime = world.roundSeconds;
  world.looseKites = [];
  world.contacts = [];
  world.winnerId = null;
  world.endReason = null;
  world.lastKiteId = null;
  for (const p of world.players) {
    Object.assign(p, {
      score: 0, cuts: 0, loots: 0, lives: CONFIG.livesPerRound, alive: false, respawnTimer: 0, kite: null,
      lineLen: CONFIG.line.startLength, health: CONFIG.line.maxHealth, sinceContact: 99, invuln: 0, feed: 0,
      taut: false, contact: null, input: { tug: false, release: false, steer: 0 },
    });
  }
}

export function getPlayer(world, id) {
  return world.players.find((p) => p.id === id);
}

export function standings(world) {
  return [...world.players].sort((a, b) => b.score - a.score || b.cuts - a.cuts);
}

function spawn(p) {
  p.alive = true;
  p.kite = {
    pos: { x: p.anchor.x, y: CONFIG.line.startLength },
    vel: { x: 0, y: 0 },
    heading: 0,
    spinDir: p.spinDir,
  };
  p.lineLen = CONFIG.line.startLength;
  p.health = CONFIG.line.maxHealth;
  p.invuln = CONFIG.spawnInvulnSeconds;
  p.sinceContact = 99;
  p.feed = 0;
  p.contact = null;
}

function loseKite(world, p, reason, events) {
  p.alive = false;
  p.kite = null;
  p.contact = null;
  p.lives -= 1;
  p.respawnTimer = CONFIG.respawnSeconds;
  events.push({ type: 'lost', playerId: p.id, reason, livesLeft: p.lives });
}

/**
 * Advance the world by dt seconds.
 * @param {Map<string,{tug?:boolean,release?:boolean,steer?:number}>} inputs
 * @returns {Array<object>} events that happened this step
 */
export function step(world, inputs, dt) {
  const events = [];
  world.time += dt;

  if (world.phase === 'countdown') {
    const before = Math.ceil(world.phaseTime);
    world.phaseTime -= dt;
    if (Math.ceil(world.phaseTime) !== before && world.phaseTime > 0) {
      events.push({ type: 'countdown', value: Math.ceil(world.phaseTime) });
    }
    if (world.phaseTime <= 0) {
      world.phase = 'playing';
      for (const p of world.players) spawn(p);
      events.push({ type: 'start' });
    }
    return events;
  }
  if (world.phase !== 'playing') return events;

  world.roundTime -= dt;
  updateWind(world, dt);

  for (const p of world.players) {
    if (!p.alive) {
      if (p.lives > 0) {
        p.respawnTimer -= dt;
        if (p.respawnTimer <= 0) {
          spawn(p);
          events.push({ type: 'respawn', playerId: p.id });
        }
      }
      continue;
    }
    stepKite(world, p, inputs.get(p.id) || {}, dt);
    if (p.kite.pos.y < CONFIG.minKiteHeight) loseKite(world, p, 'crash', events);
  }

  resolvePech(world, dt, events);
  stepLooseKites(world, dt, events);

  // Last kite flying: once one player (or nobody) has kites left, there's no one left to fight.
  // (Needs at least two players in the room, so a lone flier waiting for company isn't "the winner".)
  const contenders = world.players.filter((p) => p.lives > 0);
  if (world.players.length >= 2 && contenders.length <= 1) endRound(world, events, 'lastKite', contenders[0]);
  else if (world.roundTime <= 0) endRound(world, events, 'time');
  return events;
}

function updateWind(world, dt) {
  const w = world.wind;
  w.shiftTimer -= dt;
  if (w.shiftTimer <= 0) {
    w.shiftTimer = CONFIG.wind.shiftEverySeconds;
    w.targetX = (world.rng() * 2 - 1) * CONFIG.wind.maxX;
  }
  w.x += (w.targetX - w.x) * (1 - Math.exp(-CONFIG.wind.blendRate * dt));
}

/** One player's flight for one step. Exported so clients can predict their own kite with the same physics. */
export function stepKite(world, p, rawInput, dt) {
  const c = CONFIG.kite;
  const L = CONFIG.line;
  const k = p.kite;
  const tug = !!rawInput.tug;
  const release = !!rawInput.release && !tug;
  const steer = clamp(rawInput.steer || 0, -1, 1);
  p.input = { tug, release, steer };
  p.invuln = Math.max(0, p.invuln - dt);

  let dx = k.pos.x - p.anchor.x;
  let dy = k.pos.y - p.anchor.y;
  let dist = Math.hypot(dx, dy) || 1;
  const nX = dx / dist, nY = dy / dist;
  const taut = dist >= p.lineLen - 0.75;

  // Nose: the player turns it directly. Hands off on a taut line, the wind settles it nose-up
  // with a gentle wobble; on a slack line a fighter kite wanders in a lazy turn.
  if (steer !== 0) {
    k.heading += steer * c.turnRate * dt;
  } else if (!tug && taut) {
    const wobble = Math.sin(world.time * 2.3 + k.spinDir * 1.7) * c.wobble;
    k.heading += wrapAngle(wobble - k.heading) * (1 - Math.exp(-c.settleRate * dt));
  } else if (!tug) {
    k.heading += k.spinDir * c.slackTurnRate * dt;
  }
  k.heading = wrapAngle(k.heading);
  const noseX = Math.sin(k.heading);
  const noseY = Math.cos(k.heading);

  // Where the air would carry the kite on its own.
  let driftX = world.wind.x;
  let driftY = taut && !tug ? c.tautLift : -c.sink;
  if (release) {
    driftX = nX * c.releaseSpeed + world.wind.x;
    driftY = nY * c.releaseSpeed;
  }
  const relax = 1 - Math.exp(-c.drag * dt);
  k.vel.x += (driftX - k.vel.x) * relax;
  k.vel.y += (driftY - k.vel.y) * relax;
  if (tug) {
    k.vel.x += noseX * c.thrust * dt;
    k.vel.y += noseY * c.thrust * dt;
  }
  const speed = Math.hypot(k.vel.x, k.vel.y);
  if (speed > c.maxSpeed) {
    k.vel.x *= c.maxSpeed / speed;
    k.vel.y *= c.maxSpeed / speed;
  }
  k.pos.x += k.vel.x * dt;
  k.pos.y += k.vel.y * dt;

  // Line feed: pulling reels in (khench), releasing pays out (dheel).
  p.feed = 0;
  if (tug) {
    const next = Math.max(L.minLength, p.lineLen - L.reelRate * dt);
    p.feed = (p.lineLen - next) / dt;
    p.lineLen = next;
  } else if (release) {
    dist = Math.hypot(k.pos.x - p.anchor.x, k.pos.y - p.anchor.y);
    const next = Math.min(L.maxLength, Math.max(p.lineLen, dist));
    p.feed = (next - p.lineLen) / dt;
    p.lineLen = next;
  } else {
    // Hands-off: the flier gathers in slack so a resting kite hangs on a taut line.
    dist = Math.hypot(k.pos.x - p.anchor.x, k.pos.y - p.anchor.y);
    const slack = p.lineLen - dist;
    if (slack > 0.5) p.lineLen = Math.max(L.minLength, p.lineLen - Math.min(slack - 0.5, L.takeUpRate * dt));
  }

  // Line constraint: the kite can never be further than the line allows.
  dx = k.pos.x - p.anchor.x;
  dy = k.pos.y - p.anchor.y;
  dist = Math.hypot(dx, dy) || 1;
  if (dist > p.lineLen) {
    const ux = dx / dist, uy = dy / dist;
    k.pos.x = p.anchor.x + ux * p.lineLen;
    k.pos.y = p.anchor.y + uy * p.lineLen;
    const vr = k.vel.x * ux + k.vel.y * uy;
    if (vr > 0) {
      k.vel.x -= ux * vr;
      k.vel.y -= uy * vr;
    }
    dist = p.lineLen;
  }

  // Near the rooftops, pulling always saves the kite: its fall is slowed the lower it gets.
  if (tug && k.pos.y < c.groundSafety && k.vel.y < 0) {
    const scale = clamp((k.pos.y - CONFIG.minKiteHeight) / (c.groundSafety - CONFIG.minKiteHeight), 0.05, 1);
    k.pos.y -= k.vel.y * (1 - scale) * dt; // undo part of this step's fall
    k.vel.y *= scale;
  }
  p.taut = dist >= p.lineLen - 0.75;
}

// The right move depends on position: pull (khench) when your kite is above theirs,
// release (dheel) when it is below.
function goodMoveFor(a, b) {
  return a.kite.pos.y >= b.kite.pos.y ? 'pull' : 'release';
}

function usingMove(p, move) {
  return move === 'pull' ? p.input.tug : p.input.release;
}

function resolvePech(world, dt, events) {
  const P = CONFIG.pech;
  const alive = world.players.filter((p) => p.alive);
  const damageTaken = new Map(); // id -> { total, from: Map<id, amount> }
  world.contacts = [];
  for (const p of alive) p.contact = null;

  for (let i = 0; i < alive.length; i++) {
    for (let j = i + 1; j < alive.length; j++) {
      const A = alive[i], B = alive[j];
      const hit = segmentIntersect(A.anchor, A.kite.pos, B.anchor, B.kite.pos);
      if (!hit) continue;

      world.contacts.push({ a: A.id, b: B.id, x: hit.x, y: hit.y });
      A.sinceContact = 0;
      B.sinceContact = 0;
      const moveA = goodMoveFor(A, B);
      const moveB = goodMoveFor(B, A);
      A.contact = { withId: B.id, goodMove: moveA, x: hit.x, y: hit.y };
      B.contact = { withId: A.id, goodMove: moveB, x: hit.x, y: hit.y };

      // Relative motion of the two lines at the crossing point (anchors are fixed).
      const relX = hit.t * A.kite.vel.x - hit.u * B.kite.vel.x;
      const relY = hit.t * A.kite.vel.y - hit.u * B.kite.vel.y;
      const rel = Math.hypot(relX, relY) * P.relativeFactor;

      const sawA = (rel + A.feed) * P.sharpness * (usingMove(A, moveA) ? P.techniqueBonus : 1);
      const sawB = (rel + B.feed) * P.sharpness * (usingMove(B, moveB) ? P.techniqueBonus : 1);
      const toB = A.invuln > 0 || B.invuln > 0 ? 0 : sawA * P.damage * dt;
      const toA = A.invuln > 0 || B.invuln > 0 ? 0 : sawB * P.damage * dt;

      addDamage(damageTaken, B.id, A.id, toB);
      addDamage(damageTaken, A.id, B.id, toA);
    }
  }

  for (const p of alive) {
    const d = damageTaken.get(p.id);
    if (d) {
      p.health -= d.total;
    } else {
      p.sinceContact += dt;
      if (p.sinceContact > CONFIG.line.regenDelay) {
        p.health = Math.min(CONFIG.line.maxHealth, p.health + CONFIG.line.regen * dt);
      }
    }
  }

  // Resolve cuts after all damage is applied so simultaneous cuts are fair.
  const victims = alive.filter((p) => p.health <= 0);
  for (const victim of victims) {
    const d = damageTaken.get(victim.id);
    let cutterId = null, best = -1;
    for (const [id, amount] of d.from) if (amount > best) { best = amount; cutterId = id; }
    const cutter = getPlayer(world, cutterId);
    const cutterAlsoCut = cutter && cutter.health <= 0;
    cutKite(world, victim, cutterAlsoCut ? null : cutter, events);
  }
}

function addDamage(map, victimId, fromId, amount) {
  let d = map.get(victimId);
  if (!d) map.set(victimId, (d = { total: 0, from: new Map() }));
  d.total += amount;
  d.from.set(fromId, (d.from.get(fromId) || 0) + amount);
}

function cutKite(world, victim, cutter, events) {
  const S = CONFIG.score;
  const k = victim.kite;
  let points = 0;
  if (cutter) {
    points = S.cut;
    if (victim.score > cutter.score) points += S.cutHigherRanked;
    const leaderScore = Math.max(...world.players.map((p) => p.score));
    if (victim.score > 0 && victim.score === leaderScore) points += S.cutLeader;
    cutter.score += points;
    cutter.cuts += 1;
  }
  world.looseKites.push({
    id: world.nextLooseId++,
    ownerId: victim.id,
    color: victim.color,
    pos: { x: k.pos.x, y: k.pos.y },
    vel: { x: k.vel.x * 0.5 + world.wind.x * 2, y: 2 },
    heading: k.heading,
    spin: (world.rng() * 2 - 1) * 4,
    time: CONFIG.loot.fallSeconds,
  });
  events.push({
    type: 'cut',
    cutterId: cutter ? cutter.id : null,
    victimId: victim.id,
    points,
    x: victim.contact ? victim.contact.x : k.pos.x,
    y: victim.contact ? victim.contact.y : k.pos.y,
  });
  loseKite(world, victim, 'cut', events);
}

function stepLooseKites(world, dt, events) {
  const remaining = [];
  for (const lk of world.looseKites) {
    lk.time -= dt;
    const relax = 1 - Math.exp(-1.2 * dt);
    lk.vel.x += (world.wind.x * 2 - lk.vel.x) * relax;
    lk.vel.y += (-CONFIG.loot.fallSpeed - lk.vel.y) * relax;
    lk.pos.x += lk.vel.x * dt;
    lk.pos.y += lk.vel.y * dt;
    lk.heading += lk.spin * dt;
    if (lk.time <= 0 || lk.pos.y < 0) continue;

    let looter = null;
    for (const p of world.players) {
      if (!p.alive || p.id === lk.ownerId) continue;
      if (pointSegmentDistance(lk.pos, p.anchor, p.kite.pos) < CONFIG.loot.radius) { looter = p; break; }
    }
    if (looter) {
      looter.score += CONFIG.score.loot;
      looter.loots += 1;
      events.push({ type: 'loot', playerId: looter.id, ownerId: lk.ownerId, points: CONFIG.score.loot, x: lk.pos.x, y: lk.pos.y });
      continue;
    }
    remaining.push(lk);
  }
  world.looseKites = remaining;
}

function endRound(world, events, reason, lastKite = null) {
  world.phase = 'ended';
  world.endReason = reason;
  world.lastKiteId = lastKite ? lastKite.id : null;
  for (const p of world.players) {
    if (p.alive) p.score += CONFIG.score.survive;
  }
  if (lastKite) lastKite.score += CONFIG.score.lastKite;
  const order = standings(world);
  const winner = order[0];
  if (winner && winner.cuts > 0) {
    winner.score += CONFIG.score.roundWinner;
    world.winnerId = winner.id;
  }
  events.push({ type: 'roundEnd', reason, lastKiteId: world.lastKiteId, secondsLeft: Math.max(0, Math.ceil(world.roundTime)), winnerId: world.winnerId, standings: standings(world).map((p) => ({ id: p.id, name: p.name, color: p.color, isBot: p.isBot, score: p.score, cuts: p.cuts })) });
}
