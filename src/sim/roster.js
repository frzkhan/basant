import { SEAT_COLORS, seatAnchor } from '../net/protocol.js';

// Practice line-up: you in the middle seat, five bots on the next rooftops (34 m apart),
// close enough that the fight stays on screen. Same seats and colours as an online location.
export const PLAYER_ID = 'you';

const BOTS = [
  { name: 'Bilal', skill: 0.55 },
  { name: 'Noor', skill: 0.45 },
  { name: 'Sheru', skill: 0.7 },
  { name: 'Pari', skill: 0.35 },
  { name: 'Kaka', skill: 0.6 },
];

export function defaultRoster() {
  return [
    { id: PLAYER_ID, name: 'You', seat: 0 },
    ...BOTS.map((b, i) => ({ id: `b${i + 1}`, ...b, seat: i + 1, isBot: true })),
  ].map((p) => ({ ...p, color: SEAT_COLORS[p.seat], anchorX: seatAnchor(p.seat) }));
}
