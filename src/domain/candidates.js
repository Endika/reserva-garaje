import { footprint } from './geometry.js';

/**
 * First non-empty line of the room description markup.
 * @param {string|null} html
 * @returns {string}
 */
export function sizeLabelOf(html) {
  const lines = (html ?? '').replace(/<[^>]*>/g, '\n').split('\n');
  for (const line of lines) {
    if (line.replace(/&nbsp;/g, '').trim() !== '') return line.trim();
  }
  return '';
}

/**
 * @param {import('./types.js').Room[]} rooms
 * @param {import('./types.js').RoomShape[]} shapes
 * @param {import('./types.js').Config['parking']} parking
 * @param {import('./types.js').Slot} slot
 * @returns {import('./types.js').Candidate[]}
 */
export function selectCandidates(rooms, shapes, parking, slot) {
  const { sizeLabels, minLengthM, minWidthM } = parking;
  const needsSize = minLengthM !== null || minWidthM !== null;
  const floorRank = (/** @type {number} */ id) => {
    const i = parking.floorIds.indexOf(id);
    return i === -1 ? parking.floorIds.length : i;
  };
  /** @type {{candidate:import('./types.js').Candidate,floorRank:number}[]} */
  const kept = [];
  for (const room of rooms) {
    if (room.typeId !== parking.roomTypeId) continue;
    const priority = sizeLabels.length === 0 ? 0 : sizeLabels.indexOf(room.sizeLabel);
    if (priority === -1) continue;
    if (parking.skipIfDescription && room.description.trim() !== '') continue;
    const shape = shapes.find((s) => s.roomId === room.id);
    const fp = shape ? footprint(shape) : null;
    if (needsSize) {
      if (!fp) continue;
      // Stryker disable next-line ConditionalExpression: comparing against null coerces to 0 and footprints are always positive
      if (minLengthM !== null && fp.lengthM < minLengthM) continue;
      // Stryker disable next-line ConditionalExpression: comparing against null coerces to 0 and footprints are always positive
      if (minWidthM !== null && fp.widthM < minWidthM) continue;
    }
    const free = !room.busy.some((b) => b.start < slot.end && b.end > slot.start);
    kept.push({ candidate: { id: room.id, name: room.name, priority, free, footprint: fp }, floorRank: floorRank(room.floorId) });
  }
  return kept
    .sort((a, b) => a.candidate.priority - b.candidate.priority || a.floorRank - b.floorRank)
    .map((k) => k.candidate);
}
