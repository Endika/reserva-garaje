const SQ_FT_PER_M2 = 10.763910416709722
// A parking space is 10-16 m², that is 108-172 ft²; no room this tool measures reaches 50 m².
const MAX_AREA_M2 = 50

/**
 * The official area in square metres. Since 10/12/2026 the floor plans give it in square feet, with no unit
 * in the response, so an area no parking space reaches in square metres is read as square feet.
 * @param {number} area
 */
const squareMetres = (area) => (area > MAX_AREA_M2 ? area / SQ_FT_PER_M2 : area)

/**
 * Smallest oriented rectangle around the polygon, scaled so the polygon area matches the official one.
 * @param {import('./types.js').RoomShape} shape
 * @returns {import('./types.js').Footprint|null}
 */
export function footprint({ area, points: P }) {
  if (area <= 0) return null
  let A = 0
  for (let i = 0; i < P.length; i++) {
    const p = P[i],
      q = P[(i + 1) % P.length]
    // Stryker disable next-line AssignmentOperator: the sign of the shoelace sum is discarded by Math.abs
    A += p.x * q.y - q.x * p.y
  }
  A = Math.abs(A) / 2
  if (A === 0) return null
  let best = { w: Infinity, h: Infinity }
  for (let i = 0; i < P.length; i++) {
    const p = P[i],
      q = P[(i + 1) % P.length]
    const ang = Math.atan2(q.y - p.y, q.x - p.x),
      c = Math.cos(ang),
      sn = Math.sin(-ang)
    const xs = P.map((v) => v.x * c - v.y * sn),
      ys = P.map((v) => v.x * sn + v.y * c)
    const w = Math.max(...xs) - Math.min(...xs),
      h = Math.max(...ys) - Math.min(...ys)
    if (w * h < best.w * best.h) best = { w, h }
  }
  const k = Math.sqrt(squareMetres(area) / A)
  return { widthM: Math.min(best.w, best.h) * k, lengthM: Math.max(best.w, best.h) * k }
}
