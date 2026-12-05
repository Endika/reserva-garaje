export const DATE = '2026-12-02'
export const USER = 7

export const parkingRoom = (
  /** @type {number} */ id,
  /** @type {Partial<import('../../src/domain/types.js').Room>} */ extra = {},
) => ({
  id,
  name: `P${id}`,
  floorId: 42,
  typeId: 30,
  sizeLabel: 'Large',
  description: '',
  ...extra,
})
