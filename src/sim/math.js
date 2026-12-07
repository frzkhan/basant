export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// Intersection of segments p1->p2 and p3->p4.
// Returns { t, u, x, y } (t along the first, u along the second) or null.
export function segmentIntersect(p1, p2, p3, p4) {
  const rX = p2.x - p1.x, rY = p2.y - p1.y;
  const sX = p4.x - p3.x, sY = p4.y - p3.y;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-9) return null;
  const qpX = p3.x - p1.x, qpY = p3.y - p1.y;
  const t = (qpX * sY - qpY * sX) / denom;
  const u = (qpX * rY - qpY * rX) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u, x: p1.x + t * rX, y: p1.y + t * rY };
}

// Distance from point p to segment a->b.
export function pointSegmentDistance(p, a, b) {
  const abX = b.x - a.x, abY = b.y - a.y;
  const len2 = abX * abX + abY * abY;
  let t = len2 > 0 ? ((p.x - a.x) * abX + (p.y - a.y) * abY) / len2 : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(p.x - (a.x + t * abX), p.y - (a.y + t * abY));
}
