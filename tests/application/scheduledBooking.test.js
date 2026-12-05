import { describe, expect, it } from 'vitest'
import { runScheduledBooking } from '../../src/application/scheduledBooking.js'
import { makeConfig } from '../support/config.js'
import { setup } from '../support/booking.js'
import { DATE, USER, parkingRoom } from '../support/office.js'

describe('runScheduledBooking', () => {
  const run = (/** @type {ReturnType<typeof setup>} */ s, extra = {}) =>
    runScheduledBooking(s.deps, {
      config: s.config,
      date: DATE,
      now: false,
      dryRun: false,
      ...extra,
    })

  it('logs the target, the user and the wait', async () => {
    const s = setup({ startOffsetMs: -2000, serverOffsetMs: 100 })
    await run(s)
    expect(s.logger.lines.some((l) => l.startsWith('Target 2026-12-02, booking opens '))).toBe(true)
    expect(s.logger.lines).toContain('User Sam Doe (7), server offset 100 ms')
    expect(s.logger.lines).toContain('Waiting 2050 ms until opening')
  })

  it.each([
    { startOffsetMs: -600000, waits: false },
    { startOffsetMs: -600001, waits: true },
  ])(
    'waits for the early preparation only before ten minutes ($startOffsetMs)',
    async ({ startOffsetMs, waits }) => {
      const s = setup({ startOffsetMs })
      const seen = /** @type {number[]} */ ([])
      const gateway = {
        ...s.office.gateway,
        currentUser: async () => {
          seen.push(s.clock.now())
          return s.office.gateway.currentUser()
        },
      }
      await runScheduledBooking(
        { ...s.deps, gateway },
        { config: s.config, date: DATE, now: false, dryRun: false },
      )
      expect(seen).toEqual([s.slot.opensAt - 600000])
      expect(s.logger.lines.includes('Waiting until 10 minutes before opening')).toBe(waits)
    },
  )

  it.each([
    { startOffsetMs: 150, waits: false },
    { startOffsetMs: 149, waits: true },
    { startOffsetMs: 1000, waits: false },
  ])(
    'does not wait when the firing time has passed ($startOffsetMs)',
    async ({ startOffsetMs, waits }) => {
      const s = setup({ startOffsetMs })
      await run(s)
      expect(s.clock.now()).toBe(s.slot.opensAt + Math.max(startOffsetMs, 150))
      expect(
        s.logger.lines.some((l) => l.startsWith('Waiting ') && l.endsWith(' until opening')),
      ).toBe(waits)
    },
  )

  it('logs which candidates are free', async () => {
    const s = setup()
    await run(s)
    expect(s.logger.lines).toContain('2 candidates, free: P1, P2')
    const none = setup()
    none.office.takeRoom(1, none.slot)
    none.office.takeRoom(2, none.slot)
    await run(none)
    expect(none.logger.lines).toContain('2 candidates, free: none')
  })

  it('waits for opening and books exactly then', async () => {
    const s = setup({ startOffsetMs: -2000 })
    expect(await run(s)).toBe(0)
    expect(s.office.stored.map((r) => r.roomId)).toEqual([1])
    expect(s.clock.now()).toBe(s.slot.opensAt + 150)
  })

  it('fires earlier by the positive server offset only', async () => {
    const ahead = setup({ startOffsetMs: -2000, serverOffsetMs: 100 })
    await run(ahead)
    expect(ahead.clock.now()).toBe(ahead.slot.opensAt + 50)
    const behind = setup({ startOffsetMs: -2000, serverOffsetMs: -100 })
    await run(behind)
    expect(behind.clock.now()).toBe(behind.slot.opensAt + 150)
  })

  it('preloads before the final wait and fires the booking request first', async () => {
    const s = setup({ startOffsetMs: -3600000 })
    /** @type {{name:string, at:number}[]} */
    const calls = []
    const record = (/** @type {string} */ name) => calls.push({ name, at: s.clock.now() })
    const g = s.office.gateway
    const gateway = {
      ...g,
      currentUser: () => (record('currentUser'), g.currentUser()),
      serverOffsetMs: () => (record('serverOffsetMs'), g.serverOffsetMs()),
      rooms: (/** @type {number[]} */ f) => (record('rooms'), g.rooms(f)),
      shapes: (/** @type {number[]} */ f) => (record('shapes'), g.shapes(f)),
      reservations: (/** @type {number} */ u, /** @type {number} */ a, /** @type {number} */ b) => (
        record('reservations'),
        g.reservations(u, a, b)
      ),
      reserve: (/** @type {Parameters<typeof g.reserve>[0]} */ r) => (
        record('reserve'),
        g.reserve(r)
      ),
    }
    await runScheduledBooking(
      { ...s.deps, gateway },
      { config: s.config, date: DATE, now: false, dryRun: false },
    )
    const fireAt = s.slot.opensAt + 150
    const before = calls.filter((c) => c.at < fireAt).map((c) => c.name)
    expect(before).toContain('rooms')
    expect(before).toContain('reservations')
    expect(before).not.toContain('reserve')
    const after = calls.filter((c) => c.at >= fireAt).map((c) => c.name)
    expect(after).toEqual(['reserve'])
  })

  it('books immediately with now', async () => {
    const s = setup({ startOffsetMs: -3600000, serverLeadMinutes: 8640 + 60 })
    expect(await run(s, { now: true })).toBe(0)
    expect(s.clock.now()).toBe(s.slot.opensAt - 3600000)
  })

  it('picks the next target date when none is given', async () => {
    const s = setup({ startOffsetMs: -2000 })
    expect(await run(s, { date: null })).toBe(0)
    expect(s.office.stored[0].start).toBe(s.slot.start)
  })

  it('does not load candidates when parking is already held', async () => {
    const s = setup()
    await s.office.gateway.reserve({ userId: USER, roomId: 1, centerId: 20, slot: s.slot })
    expect(await run(s)).toBe(0)
    expect(s.logger.lines.some((l) => /candidates/.test(l))).toBe(false)
    expect(s.office.stored).toHaveLength(1)
  })

  it('returns 1 when parking fails, and 1 when only the desk fails', async () => {
    const full = setup()
    full.office.takeRoom(1, full.slot)
    full.office.takeRoom(2, full.slot)
    expect(await run(full)).toBe(1)

    const rooms = [parkingRoom(1), { ...parkingRoom(9), name: 'D9', typeId: 31 }]
    const noDesk = setup({ rooms, config: makeConfig({ desk: { roomId: 9, name: 'D9' } }) })
    noDesk.office.takeRoom(9, noDesk.slot)
    expect(await run(noDesk)).toBe(1)
    expect(noDesk.office.stored.some((r) => r.userId === USER && r.roomId === 1)).toBe(true)
  })
})
