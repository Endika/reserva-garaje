import { describe, expect, it } from 'vitest'
import { bookDesk } from '../../src/application/bookDesk.js'
import { makeConfig } from '../support/config.js'
import { setup, input } from '../support/booking.js'
import { USER, parkingRoom } from '../support/office.js'

describe('bookDesk', () => {
  const deskRooms = [parkingRoom(1), { ...parkingRoom(9), name: 'D9', typeId: 31, floorId: 50 }]
  const deskConfig = () => makeConfig({ desk: { roomId: 9, name: 'D9' } })

  it('skips when no desk is configured', async () => {
    const s = setup()
    expect(await bookDesk(s.deps, input(s))).toEqual({
      booked: true,
      already: false,
      skipped: true,
    })
    expect(s.office.stored).toEqual([])
  })

  it('does not book a desk that is already reserved', async () => {
    const s = setup({ rooms: deskRooms, config: deskConfig() })
    await s.office.gateway.reserve({ userId: USER, roomId: 9, centerId: 20, slot: s.slot })
    expect(await bookDesk(s.deps, input(s))).toEqual({
      booked: true,
      already: true,
      skipped: false,
    })
    expect(s.office.stored).toHaveLength(1)
    expect(s.notifier.sent).toEqual([])
    expect(s.logger.lines).toContain('Already holding desk D9 on 2026-12-02')
  })

  it('books and notifies when free, but only logs on a dry run', async () => {
    const s = setup({ rooms: deskRooms, config: deskConfig() })
    expect(await bookDesk(s.deps, input(s, { dryRun: true }))).toEqual({
      booked: true,
      already: false,
      skipped: false,
    })
    expect(s.office.stored).toEqual([])
    expect(s.logger.lines).toContain('Dry run: would book desk D9 on 2026-12-02')
    expect(await bookDesk(s.deps, input(s))).toEqual({
      booked: true,
      already: false,
      skipped: false,
    })
    expect(s.office.stored).toEqual([
      {
        id: 1,
        userId: USER,
        roomId: 9,
        centerId: 20,
        start: s.slot.start,
        end: s.slot.end,
        checkedIn: false,
      },
    ])
    expect(s.notifier.sent).toEqual([{ title: 'Desk booked', message: 'D9 on 2026-12-02' }])
    expect(s.logger.lines).toContain('Booked desk D9 on 2026-12-02')
  })

  it('retries on lead time, up to 20 attempts', async () => {
    const s = setup({ rooms: deskRooms, config: deskConfig(), startOffsetMs: -1000 })
    expect((await bookDesk(s.deps, input(s))).booked).toBe(true)
    expect(s.office.reserveCalls.get(9)).toBe(3)

    const closed = setup({ rooms: deskRooms, config: deskConfig(), startOffsetMs: -600000 })
    expect(await bookDesk(closed.deps, input(closed))).toEqual({
      booked: false,
      already: false,
      skipped: false,
    })
    expect(closed.office.reserveCalls.get(9)).toBe(20)
    expect(closed.notifier.sent).toEqual([
      { title: 'Desk booking failed', message: 'Could not book D9 on 2026-12-02' },
    ])
    expect(closed.logger.lines.at(-1)).toBe('Could not book desk D9 on 2026-12-02')
  })

  it('does not retry other refusals nor late lead-time refusals', async () => {
    const taken = setup({ rooms: deskRooms, config: deskConfig() })
    taken.office.takeRoom(9, taken.slot)
    expect(await bookDesk(taken.deps, input(taken))).toEqual({
      booked: false,
      already: false,
      skipped: false,
    })
    expect(taken.office.reserveCalls.get(9)).toBe(1)

    const late = setup({
      rooms: deskRooms,
      config: deskConfig(),
      startOffsetMs: 21000,
      serverLeadMinutes: 8639,
    })
    expect((await bookDesk(late.deps, input(late))).booked).toBe(false)
    expect(late.office.reserveCalls.get(9)).toBe(1)
  })

  it.each([
    { stored: true, calls: 1 },
    { stored: false, calls: 2 },
  ])('recovers from a network error (stored: $stored)', async ({ stored, calls }) => {
    const s = setup({ rooms: deskRooms, config: deskConfig() })
    s.office.failNextReserveWithNetworkError({ stored })
    expect(await bookDesk(s.deps, input(s))).toEqual({
      booked: true,
      already: false,
      skipped: false,
    })
    expect(s.office.stored).toHaveLength(1)
    expect(s.office.reserveCalls.get(9)).toBe(calls)
    expect(s.notifier.sent).toHaveLength(1)
  })

  it('recognises the desk by its id, not by its name', async () => {
    const renamed = setup({
      rooms: [parkingRoom(1), { ...deskRooms[1], name: 'Renamed desk' }],
      config: deskConfig(),
    })
    await renamed.office.gateway.reserve({
      userId: USER,
      roomId: 9,
      centerId: 20,
      slot: renamed.slot,
    })
    expect((await bookDesk(renamed.deps, input(renamed))).already).toBe(true)

    const lookalike = setup({
      rooms: [...deskRooms, { ...parkingRoom(10), name: 'D9', typeId: 31, floorId: 50 }],
      config: deskConfig(),
    })
    await lookalike.office.gateway.reserve({
      userId: USER,
      roomId: 10,
      centerId: 20,
      slot: lookalike.slot,
    })
    expect((await bookDesk(lookalike.deps, input(lookalike))).already).toBe(false)
  })

  it('only counts overlapping reservations of the configured desk', async () => {
    const s = setup({ rooms: deskRooms, config: deskConfig() })
    const hour = 3600000
    s.clock.advance(8 * hour)
    await s.office.gateway.reserve({ userId: USER, roomId: 1, centerId: 20, slot: s.slot })
    await s.office.gateway.reserve({
      userId: USER,
      roomId: 9,
      centerId: 20,
      slot: { start: s.slot.end, end: s.slot.end + hour },
    })
    await s.office.gateway.reserve({
      userId: USER,
      roomId: 9,
      centerId: 20,
      slot: { start: s.slot.start - hour, end: s.slot.start },
    })
    expect((await bookDesk(s.deps, input(s))).already).toBe(false)
  })

  it('retries once more at exactly the end of the grace period and logs refusals', async () => {
    const s = setup({
      rooms: deskRooms,
      config: deskConfig(),
      startOffsetMs: 20000,
      serverLeadMinutes: 8639,
    })
    await bookDesk(s.deps, input(s))
    expect(s.office.reserveCalls.get(9)).toBe(2)
    expect(s.logger.lines).toContain('D9 refused: reservations.error.Max_Lead_Time')
  })

  it('rethrows unexpected errors', async () => {
    const s = setup({ rooms: deskRooms, config: deskConfig() })
    const gateway = {
      ...s.office.gateway,
      reserve: async () => {
        throw new Error('boom')
      },
    }
    await expect(bookDesk({ ...s.deps, gateway }, input(s))).rejects.toThrow('boom')
  })
})
