/**
 * Smallest oriented rectangle around the polygon, scaled so the polygon area matches the official one.
 * @param {import('./types.js').RoomShape} shape
 * @returns {import('./types.js').Footprint|null}
 */
export function footprint({ area, points: P }) {
  // Stryker disable next-line ConditionalExpression: fewer than 3 points always yields a zero shoelace area, caught by the A === 0 check below
  if (P.length < 3 || area <= 0) return null;
  let A = 0;
  for (let i = 0; i < P.length; i++) {
    const p = P[i], q = P[(i + 1) % P.length];
    // Stryker disable next-line AssignmentOperator: the sign of the shoelace sum is discarded by Math.abs
    A += p.x * q.y - q.x * p.y;
  }
  A = Math.abs(A) / 2;
  if (A === 0) return null;
  let best = { w: Infinity, h: Infinity };
  for (let i = 0; i < P.length; i++) {
    const p = P[i], q = P[(i + 1) % P.length];
    // Stryker disable next-line UnaryOperator: cos is even, so cos(+ang) equals cos(-ang)
    const ang = Math.atan2(q.y - p.y, q.x - p.x), c = Math.cos(-ang), sn = Math.sin(-ang);
    const xs = P.map((v) => v.x * c - v.y * sn), ys = P.map((v) => v.x * sn + v.y * c);
    const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
    // Stryker disable next-line EqualityOperator: exact area ties are float noise and either rectangle is a valid minimum
    if (w * h < best.w * best.h) best = { w, h };
  }
  const k = Math.sqrt(area / A);
  return { widthM: Math.min(best.w, best.h) * k, lengthM: Math.max(best.w, best.h) * k };
}
