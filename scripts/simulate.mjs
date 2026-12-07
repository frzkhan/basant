// Headless balance check: every seat is a bot, run full rounds, print stats.
// Usage: npm run sim -- [rounds]
import { CONFIG } from '../src/sim/config.js';
import { createWorld, step, standings } from '../src/sim/world.js';
import { botInput } from '../src/sim/bot.js';
import { defaultRoster } from '../src/sim/roster.js';

const rounds = Number(process.argv[2] || 3);
let seed = 12345;
const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

const totals = { cuts: 0, crashes: 0, loots: 0, pechs: 0, pechSeconds: 0, airborne: 0, samples: 0, avgHeight: 0 };

for (let r = 0; r < rounds; r++) {
  const roster = defaultRoster().map((p) => ({ ...p, isBot: true, skill: p.skill ?? 0.5 }));
  const world = createWorld({ players: roster, rng });
  const active = new Map(); // pair key -> start time
  while (world.phase !== 'ended') {
    const inputs = new Map();
    for (const p of world.players) inputs.set(p.id, botInput(world, p, CONFIG.step));
    const events = step(world, inputs, CONFIG.step);
    for (const e of events) {
      if (e.type === 'cut') totals.cuts++;
      if (e.type === 'lost' && e.reason === 'crash') totals.crashes++;
      if (e.type === 'loot') totals.loots++;
    }
    const now = new Set(world.contacts.map((c) => `${c.a}|${c.b}`));
    for (const key of now) if (!active.has(key)) active.set(key, world.time);
    for (const [key, start] of active) {
      if (!now.has(key)) {
        totals.pechs++;
        totals.pechSeconds += world.time - start;
        active.delete(key);
      }
    }
    if (world.phase === 'playing') {
      for (const p of world.players) {
        totals.samples++;
        if (p.alive) { totals.airborne++; totals.avgHeight += p.kite.pos.y; }
      }
    }
  }
  console.log(`Round ${r + 1} (${world.endReason}, ${Math.round(roundLen(world))}s):`, standings(world).map((p) => `${p.name} ${p.score} (${p.cuts} cuts, ${p.lives} kites left)`).join(' | '));
}

console.log('\nPer round averages');
console.log('  cuts:', (totals.cuts / rounds).toFixed(1));
console.log('  crashes:', (totals.crashes / rounds).toFixed(1));
console.log('  loots:', (totals.loots / rounds).toFixed(1));
console.log('  pech contacts:', (totals.pechs / rounds).toFixed(1), ' avg length (s):', (totals.pechSeconds / Math.max(1, totals.pechs)).toFixed(2));
console.log('  time airborne:', ((100 * totals.airborne) / totals.samples).toFixed(0) + '%', ' avg kite height (m):', (totals.avgHeight / Math.max(1, totals.airborne)).toFixed(0));

function roundLen(world) {
  return world.time - CONFIG.countdownSeconds;
}
