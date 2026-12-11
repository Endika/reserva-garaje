import { describe, expect, it } from 'vitest'
import { selectCandidates, sizeLabelOf } from '../../src/domain/candidates.js'
import { footprint } from '../../src/domain/geometry.js'
import { makeConfig } from '../support/config.js'

const rect = (/** @type {number} */ w, /** @type {number} */ h) => [
  { x: 0, y: 0 },
  { x: w, y: 0 },
  { x: w, y: h },
  { x: 0, y: h },
]

describe('footprint', () => {
  it('measures a rectangle calibrated with the official area', () => {
    const f = footprint({ roomId: 1, area: 12.5, points: rect(4, 2) })
    expect(f?.widthM).toBeCloseTo(2.5, 9)
    expect(f?.lengthM).toBeCloseTo(5, 9)
  })

  it('reads an official area above 50 as square feet, as the floor plans give it since 10/12/2026', () => {
    const SQ_FT_PER_M2 = 10.763910416709722
    const f = footprint({ roomId: 1, area: 12.5 * SQ_FT_PER_M2, points: rect(4, 2) })
    expect(f?.widthM).toBeCloseTo(2.5, 9)
    expect(f?.lengthM).toBeCloseTo(5, 9)
  })

  it('reads an official area of exactly 50 as square metres', () => {
    expect(footprint({ roomId: 1, area: 50, points: rect(10, 5) })?.lengthM).toBeCloseTo(10, 9)
    expect(footprint({ roomId: 1, area: 50.5, points: rect(10, 5) })?.lengthM).toBeCloseTo(
      Math.sqrt(50.5 / 10.763910416709722 / 50) * 10,
      9,
    )
  })

  it('is rotation invariant', () => {
    const a = Math.PI / 6
    const points = rect(4, 2).map((p) => ({
      x: p.x * Math.cos(a) - p.y * Math.sin(a),
      y: p.x * Math.sin(a) + p.y * Math.cos(a),
    }))
    const f = footprint({ roomId: 1, area: 12.5, points })
    expect(f?.widthM).toBeCloseTo(2.5, 9)
    expect(f?.lengthM).toBeCloseTo(5, 9)
  })

  it('uses the tightest rectangle of a non-rectangular polygon', () => {
    const f = footprint({
      roomId: 1,
      area: 2,
      points: [
        { x: 2, y: 1 },
        { x: 0, y: 0 },
        { x: 4, y: 0 },
      ],
    })
    expect(f?.widthM).toBeCloseTo(1, 9)
    expect(f?.lengthM).toBeCloseTo(4, 9)
  })

  it('measures a rotated and translated triangle', () => {
    const a = Math.PI / 6
    const points = [
      { x: 2, y: 1 },
      { x: 0, y: 0 },
      { x: 4, y: 0 },
    ].map((p) => ({
      x: p.x * Math.cos(a) - p.y * Math.sin(a) + 10,
      y: p.x * Math.sin(a) + p.y * Math.cos(a) - 7,
    }))
    const f = footprint({ roomId: 1, area: 2, points })
    expect(f?.widthM).toBeCloseTo(1, 9)
    expect(f?.lengthM).toBeCloseTo(4, 9)
  })

  it('keeps the first of two equally small rectangles', () => {
    const f = footprint({
      roomId: 1,
      area: 2,
      points: [
        { x: 0, y: 2 },
        { x: 0, y: 0 },
        { x: 2, y: 0 },
      ],
    })
    expect(f?.widthM).toBeCloseTo(2, 9)
    expect(f?.lengthM).toBeCloseTo(2, 9)
  })

  it.each([
    ['two points', { roomId: 1, area: 5, points: rect(4, 2).slice(0, 2) }],
    ['zero area', { roomId: 1, area: 0, points: rect(4, 2) }],
    [
      'collinear points',
      {
        roomId: 1,
        area: 5,
        points: [
          { x: 0, y: 0 },
          { x: 1, y: 1 },
          { x: 2, y: 2 },
        ],
      },
    ],
  ])('returns null for %s', (_name, shape) => {
    expect(footprint(shape)).toBeNull()
  })
})

describe('sizeLabelOf', () => {
  it.each([
    ['<p>Small</p><p><br /></p>', 'Small'],
    ['<p>Moto</p><p>\n</p><p>Marked M4</p>', 'Moto'],
    ['<p>&nbsp;</p><p> Large </p>', 'Large'],
    ['<p>  </p>', ''],
    ['<p>  </p><p>Large</p>', 'Large'],
    ['', ''],
    [null, ''],
  ])('%j -> %j', (html, expected) => {
    expect(sizeLabelOf(html)).toBe(expected)
  })
})

describe('selectCandidates', () => {
  const H = 3_600_000
  const slot = { start: 9 * H, end: 16 * H }
  const room = (
    /** @type {number} */ id,
    /** @type {Partial<import('../../src/domain/types.js').Room>} */ o = {},
  ) => ({
    id,
    name: `P${id}`,
    floorId: 41,
    typeId: 30,
    sizeLabel: 'Large',
    description: '',
    busy: [],
    ...o,
  })
  const shape = (/** @type {number} */ roomId, w = 5, h = 2.5) => ({
    roomId,
    area: w * h,
    points: rect(w, h),
  })
  const rooms = [
    room(1),
    room(2, { floorId: 42 }),
    room(3, { sizeLabel: 'Medium', busy: [{ start: 9 * H, end: 10 * H }] }),
    room(4, { sizeLabel: 'Small' }),
    room(5, { description: ' Reduced mobility ' }),
    room(6, { typeId: 99 }),
    room(7),
    room(8, { sizeLabel: 'Medium', floorId: 42 }),
  ]
  const shapes = [shape(1), shape(2), shape(3), shape(4), shape(5), shape(6), shape(7, 4, 2.5)]
  const ids = (/** @type {import('../../src/domain/types.js').Candidate[]} */ c) =>
    c.map((x) => [x.id, x.priority, x.free])
  const parking = (
    /** @type {Partial<import('../../src/domain/types.js').Config['parking']>} */ o,
  ) =>
    makeConfig({
      parking: {
        ...makeConfig().parking,
        floorIds: [42, 41],
        sizeLabels: ['Large', 'Medium'],
        minLengthM: 4.85,
        minWidthM: 2.2,
        ...o,
      },
    }).parking

  it('filters, ranks by priority then floor, and flags busy rooms', () => {
    const result = selectCandidates(rooms, shapes, parking({}), slot)
    expect(ids(result)).toEqual([
      [2, 0, true],
      [1, 0, true],
      [3, 1, false],
    ])
    expect(result[0]).toEqual({
      id: 2,
      name: 'P2',
      priority: 0,
      free: true,
      footprint: { widthM: 2.5, lengthM: 5 },
    })
  })

  it('keeps rooms without a shape when no minimum is set', () => {
    const result = selectCandidates(
      rooms,
      shapes,
      parking({ minLengthM: null, minWidthM: null }),
      slot,
    )
    expect(ids(result)).toEqual([
      [2, 0, true],
      [1, 0, true],
      [7, 0, true],
      [8, 1, true],
      [3, 1, false],
    ])
    expect(result.find((c) => c.id === 8)?.footprint).toBeNull()
  })

  it('applies a single minimum and compares inclusively', () => {
    expect(
      ids(selectCandidates(rooms, shapes, parking({ minLengthM: 5, minWidthM: null }), slot)).map(
        (x) => x[0],
      ),
    ).toEqual([2, 1, 3])
    expect(
      ids(selectCandidates(rooms, shapes, parking({ minLengthM: null, minWidthM: 2.5 }), slot)).map(
        (x) => x[0],
      ),
    ).toEqual([2, 1, 7, 3])
    expect(
      ids(selectCandidates(rooms, shapes, parking({ minLengthM: null, minWidthM: 2.6 }), slot)),
    ).toEqual([])
    expect(
      ids(selectCandidates(rooms, shapes, parking({ minLengthM: 5.1, minWidthM: null }), slot)),
    ).toEqual([])
  })

  it('gives priority 0 to every label when none is configured', () => {
    const result = selectCandidates(
      rooms,
      shapes,
      parking({ sizeLabels: [], minLengthM: null, minWidthM: null }),
      slot,
    )
    expect(ids(result)).toEqual([
      [2, 0, true],
      [8, 0, true],
      [1, 0, true],
      [3, 0, false],
      [4, 0, true],
      [7, 0, true],
    ])
  })

  it('ignores whitespace-only descriptions', () => {
    const result = selectCandidates(
      [room(1, { description: '  \n' })],
      [shape(1)],
      parking({}),
      slot,
    )
    expect(result.map((c) => c.id)).toEqual([1])
  })

  it('includes descriptions when skipIfDescription is off', () => {
    const result = selectCandidates(rooms, shapes, parking({ skipIfDescription: false }), slot)
    expect(result.map((c) => c.id)).toEqual([2, 1, 5, 3])
  })

  it('sorts floors missing from the config last', () => {
    const result = selectCandidates(
      [room(1, { floorId: 43 }), room(2)],
      [shape(1), shape(2)],
      parking({}),
      slot,
    )
    expect(result.map((c) => c.id)).toEqual([2, 1])
  })

  it('treats bookings touching the slot edges as free and overlaps as busy', () => {
    const at = (/** @type {number} */ start, /** @type {number} */ end) =>
      selectCandidates([room(1, { busy: [{ start, end }] })], [shape(1)], parking({}), slot)[0].free
    expect(at(8 * H, 9 * H)).toBe(true)
    expect(at(16 * H, 17 * H)).toBe(true)
    expect(at(8 * H, 9 * H + 1)).toBe(false)
    expect(at(16 * H - 1, 17 * H)).toBe(false)
  })
})
