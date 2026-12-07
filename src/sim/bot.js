// Bot pilots. They produce the same inputs a human does (tug, release, steer),
// so they obey exactly the same physics.
import { clamp, wrapAngle } from './math.js';

const IDLE = { tug: false, release: false, steer: 0 };

export function botInput(world, p, dt) {
  if (world.phase !== 'playing' || !p.alive) return IDLE;
  const rng = world.rng;
  const b = (p.bot ||= { targetId: null, retarget: 0, pechChoice: null, pechTimer: 0, tugTime: 0, releaseTime: 0, sideBias: 1 });
  const k = p.kite;
  const skill = p.skill;

  // In a pech: commit to pull or release for a short burst; better bots pick right more often.
  if (p.contact) {
    b.pechTimer -= dt;
    if (b.pechTimer <= 0 || !b.pechChoice) {
      const correct = rng() < 0.45 + 0.45 * skill;
      const good = p.contact.goodMove;
      b.pechChoice = correct ? good : good === 'pull' ? 'release' : 'pull';
      b.pechTimer = 0.5 + rng() * (1.2 - skill * 0.6);
    }
    return b.pechChoice === 'pull' ? { tug: true, release: false, steer: 0 } : { tug: false, release: true, steer: 0 };
  }
  b.pechChoice = null;

  // Pick a target every few seconds: usually the nearest kite, sometimes a random one.
  b.retarget -= dt;
  let target = world.players.find((q) => q.id === b.targetId);
  if ((b.targetId && (!target || !target.alive)) || b.retarget <= 0) {
    const others = world.players.filter((q) => q.alive && q.id !== p.id);
    others.sort((a, c) => dist(a.kite.pos, k.pos) - dist(c.kite.pos, k.pos));
    // Bots take breaks between attacks; braver bots break less.
    const attack = others.length && rng() < 0.4 + 0.3 * skill;
    target = attack ? (rng() < 0.7 ? others[0] : others[Math.floor(rng() * others.length)]) : null;
    b.targetId = target ? target.id : null;
    b.cruiseX = p.anchor.x + (rng() * 2 - 1) * 30;
    b.retarget = attack ? 4 + rng() * 4 : 5 + rng() * 6;
  }

  // A short line can't climb or reach anyone: let line out first.
  if (b.releaseTime <= 0 && p.lineLen < 45) b.releaseTime = 0.8 + rng() * 0.6;

  // Decide where to fly.
  let aim;
  if (k.pos.y < 32) {
    aim = { x: k.pos.x + (p.anchor.x - k.pos.x) * 0.4, y: k.pos.y + 40 }; // climb to safety
  } else if (target) {
    // Fly across the target's line so the two lines cross.
    const ta = target.anchor, tk = target.kite.pos;
    const qx = ta.x + (tk.x - ta.x) * 0.6, qy = ta.y + (tk.y - ta.y) * 0.6;
    const len = Math.hypot(tk.x - ta.x, tk.y - ta.y) || 1;
    const nx = -(tk.y - ta.y) / len, ny = (tk.x - ta.x) / len;
    const side = Math.sign((k.pos.x - qx) * nx + (k.pos.y - qy) * ny) || 1;
    aim = { x: qx - nx * side * 18, y: Math.max(40, qy - ny * side * 18) };
  } else {
    aim = { x: b.cruiseX ?? p.anchor.x, y: 75 }; // cruise above home
  }

  // Let line out when the target is out of reach, in short bursts.
  const aimDist = Math.hypot(aim.x - p.anchor.x, aim.y - p.anchor.y);
  if (b.releaseTime > 0) {
    b.releaseTime -= dt;
    return { tug: false, release: true, steer: 0 };
  }
  if (k.pos.y > 40 && p.lineLen < Math.min(150, aimDist + 10) && rng() < dt * 1.5) {
    b.releaseTime = 0.4 + rng() * 0.6;
  }

  // Pull only when the spinning nose points roughly where we want to go.
  const desired = Math.atan2(aim.x - k.pos.x, aim.y - k.pos.y);
  const diff = wrapAngle(desired - k.heading);
  const tolerance = 0.3 + 0.35 * (1 - skill);
  let tug = false;
  if (b.tugTime > 0) {
    tug = Math.abs(diff) < 1.0 && b.tugTime < 1.3;
    b.tugTime = tug ? b.tugTime + dt : 0;
  } else if (Math.abs(diff) < tolerance) {
    tug = true;
    b.tugTime = dt;
  }
  return { tug, release: false, steer: clamp(diff * 2.5, -1, 1) };
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
