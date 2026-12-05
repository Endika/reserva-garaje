import { describe, expect, it } from 'vitest'
import { NetworkError, SessionExpiredError } from '../../src/application/errors.js'
import { watchCancellations } from '../../src/application/watchCancellations.js'
import { bookingSlot, zonedMs } from '../../src/domain/time.js'
import { DAY_MS, config, reserve, setup } from '../support/operations.js'
import { DATE, USER, parkingRoom } from '../support/office.js'

const OTHER_DATE = '2026-12-07'

describe('watchCancellations', () => {
  const slot = bookingSlot(DATE, config)
  const otherSlot = bookingSlot(OTHER_DATE, config)
  const base = { config, userId: USER, everySeconds: 30, dryRun: false, stopAt: null }
  const bothOpen = zonedMs('2026-12-01', '09:00', config.timeZone)

  it('books a freed room in round 3 of a single-day watch, querying only that day', async () => {
    const s = setup({
      rooms: [parkingRoom(1)],
      startMs: slot.opensAt + 3600000,
      onSleep: (n) => {
        if (n === 2) s.office.freeRoom(1, slot)
      },
    })
    const startMs = s.clock.now()
    s.office.takeRoom(1, slot)
    const result = await watchCancellations(s.deps, { ...base, date: DATE })
    expect(result).toEqual({ booked: [`${DATE} P1`], held: false })
    expect(s.clock.now()).toBe(startMs + 60000)
    expect(s.notifier.sent).toEqual([
      { title: 'Parking space booked', message: `P1 on ${DATE} 08:45-16:00` },
    ])
    expect(s.office.reserveCalls.get(1)).toBe(1)
    expect(s.office.stored.map((r) => [r.start, r.end])).toEqual([[slot.start, slot.end]])
    for (const q of s.office.reservationQueries) {
      expect(q.from).toBeGreaterThanOrEqual(slot.start - DAY_MS)
      expect(q.to).toBeLessThanOrEqual(slot.end + DAY_MS)
    }
    expect(s.logger.lines.filter((l) => l === `${DATE}: 0 free`)).toHaveLength(2)
    expect(s.logger.lines).toContain(`${DATE}: 1 free (P1)`)
  })

  it('books each open day without an explicit date', async () => {
    const s = setup({ startMs: bothOpen })
    const result = await watchCancellations(s.deps, {
      ...base,
      date: null,
      stopAt: bothOpen + 1000,
    })
    expect(result).toEqual({ booked: [`${DATE} P1`, `${OTHER_DATE} P1`], held: false })
    expect(s.office.stored.map((r) => r.start)).toEqual([slot.start, otherSlot.start])
    expect(s.notifier.sent.map((n) => n.message)).toEqual([
      `P1 on ${DATE} 08:45-16:00`,
      `P1 on ${OTHER_DATE} 08:45-16:00`,
    ])
  })

  it('keeps watching when a listed day starts under the round', async () => {
    let jumped = false
    const s = setup({
      startMs: bothOpen,
      onRoomsCall: () => {
        if (jumped) return
        jumped = true
        s.clock.advance(otherSlot.start + 300000 - s.clock.now())
      },
    })
    const result = await watchCancellations(s.deps, {
      ...base,
      date: null,
      stopAt: otherSlot.start + 3600000,
    })
    expect(result.booked).toEqual([`${DATE} P1`, '2026-12-09 P1'])
  })

  it('skips a day already held and keeps watching until stopAt', async () => {
    const s = setup({ startMs: bothOpen })
    reserve(s, 1, 2, slot)
    const result = await watchCancellations(s.deps, {
      ...base,
      date: null,
      stopAt: bothOpen + 90000,
    })
    expect(result).toEqual({ booked: [`${OTHER_DATE} P1`], held: false })
    expect(s.office.stored).toHaveLength(2)
    expect(s.clock.now()).toBe(bothOpen + 90000)
    expect(s.office.reserveCalls.get(1)).toBe(1)
  })

  it('does not stop before stopAt and does not start after it', async () => {
    const s = setup({ rooms: [], startMs: bothOpen })
    await watchCancellations(s.deps, { ...base, date: null, stopAt: bothOpen + 75000 })
    expect(s.clock.now()).toBe(bothOpen + 90000)
    const late = setup({ startMs: bothOpen })
    const result = await watchCancellations(late.deps, { ...base, date: null, stopAt: bothOpen })
    expect(result).toEqual({ booked: [], held: false })
    expect(late.office.reservationQueries).toEqual([])
  })

  it('ends a single-day watch when the slot starts with nothing booked', async () => {
    const s = setup({ rooms: [parkingRoom(1)], startMs: slot.start - 45000 })
    s.office.takeRoom(1, slot)
    const result = await watchCancellations(s.deps, { ...base, date: DATE })
    expect(result).toEqual({ booked: [], held: false })
    expect(s.clock.now()).toBe(slot.start + 15000)
    expect(s.office.reserveCalls.size).toBe(0)
    expect(s.notifier.sent).toEqual([])
  })

  it('ends a single-day watch at the exact start instant', async () => {
    const s = setup({ startMs: slot.start })
    const result = await watchCancellations(s.deps, { ...base, date: DATE })
    expect(result).toEqual({ booked: [], held: false })
    expect(s.office.reservationQueries).toEqual([])
  })

  it('starts watching at the exact instant the window opens', async () => {
    const s = setup({ startMs: slot.opensAt })
    const result = await watchCancellations(s.deps, { ...base, date: DATE })
    expect(result).toEqual({ booked: [`${DATE} P1`], held: false })
    expect(s.clock.now()).toBe(slot.opensAt)
  })

  it('waits for a single-day window that is not open yet', async () => {
    const startMs = slot.opensAt - 100000
    const s = setup({ startMs })
    const result = await watchCancellations(s.deps, {
      ...base,
      date: DATE,
      stopAt: startMs + 90000,
    })
    expect(result).toEqual({ booked: [], held: false })
    expect(s.clock.now()).toBe(startMs + 90000)
    expect(s.office.reservationQueries).toEqual([])
    expect(s.office.reserveCalls.size).toBe(0)
  })

  it('ends a single-day watch when the day is already held', async () => {
    const s = setup({ startMs: slot.opensAt + 1000 })
    reserve(s, 1, 2, slot)
    const result = await watchCancellations(s.deps, { ...base, date: DATE })
    expect(result).toEqual({ booked: [], held: true })
    expect(s.logger.lines).toEqual([`Already holding parking P2 on ${DATE}`])
    expect(s.office.reserveCalls.size).toBe(0)
  })

  it('counts a dry-run booking without reserving or notifying, and lists the free rooms', async () => {
    const s = setup({ startMs: slot.opensAt + 1000 })
    const result = await watchCancellations(s.deps, { ...base, date: DATE, dryRun: true })
    expect(result).toEqual({ booked: [`${DATE} P1`], held: false })
    expect(s.logger.lines[0]).toBe(`${DATE}: 2 free (P1, P2)`)
    expect(s.office.stored).toEqual([])
    expect(s.notifier.sent).toEqual([])
  })

  it('reports each day once in a multi-round dry run', async () => {
    const s = setup({ startMs: bothOpen })
    const result = await watchCancellations(s.deps, {
      ...base,
      date: null,
      dryRun: true,
      stopAt: bothOpen + 90000,
    })
    expect(result).toEqual({ booked: [`${DATE} P1`, `${OTHER_DATE} P1`], held: false })
    expect(s.office.reserveCalls.size).toBe(0)
  })

  it('abandons the round on a network error and keeps watching', async () => {
    const s = setup({ startMs: slot.opensAt + 1000 })
    s.office.failNextCalls(1, () => new NetworkError('reset'))
    const result = await watchCancellations(s.deps, { ...base, date: DATE })
    expect(result).toEqual({ booked: [`${DATE} P1`], held: false })
    expect(s.logger.lines).toContain('Network error; retrying next round: reset')
    expect(s.clock.now()).toBe(slot.opensAt + 1000 + 30000)
  })

  it.each([
    { name: 'explicit date', date: DATE, stopAt: null },
    { name: 'no date', date: null, stopAt: slot.opensAt + 40000 },
  ])('announces a booking confirmed one round late ($name)', async ({ date, stopAt }) => {
    const startMs = date === null ? bothOpen : slot.opensAt + 1000
    const s = setup({ startMs, rooms: [parkingRoom(1)] })
    s.office.failNextReserveWithNetworkError({ stored: true })
    // Let the day's pre-check through, then fail the verification that follows the reserve.
    s.office.failNextCalls(1, () => new NetworkError('reset'), 'reservations', 1)
    const result = await watchCancellations(s.deps, {
      ...base,
      date,
      stopAt: stopAt === null ? null : startMs + 40000,
    })
    expect([...result.booked].sort()).toEqual(
      date === null ? [`${DATE} P1`, `${OTHER_DATE} P1`] : [`${DATE} P1`],
    )
    if (date !== null) expect(s.clock.now()).toBe(startMs + 30000)
    expect(s.office.stored.filter((r) => r.start === slot.start)).toHaveLength(1)
    expect(
      s.notifier.sent.filter(
        (n) => n.title === 'Parking space booked' && n.message.startsWith(`P1 on ${DATE}`),
      ),
    ).toHaveLength(1)
  })

  it('announces a late-appearing booking after a network error that looked like a failure', async () => {
    const s = setup({
      rooms: [parkingRoom(1)],
      startMs: slot.opensAt + 1000,
      onSleep: (n) => {
        if (n === 1) reserve(s, 1, 1, slot)
      },
    })
    s.office.failNextReserveWithNetworkError({ stored: false })
    const result = await watchCancellations(s.deps, { ...base, date: DATE })
    expect(result).toEqual({ booked: [`${DATE} P1`], held: false })
    expect(s.notifier.sent).toHaveLength(1)
  })

  it('does not announce a reservation made elsewhere after a plain failed round', async () => {
    const s = setup({
      rooms: [parkingRoom(1)],
      startMs: bothOpen,
      onSleep: (n) => {
        if (n === 1) reserve(s, 1, 1, slot)
      },
    })
    s.office.takeRoom(1, slot)
    s.office.takeRoom(1, otherSlot)
    const result = await watchCancellations(s.deps, {
      ...base,
      date: null,
      stopAt: bothOpen + 60000,
    })
    expect(result).toEqual({ booked: [], held: false })
    expect(s.notifier.sent).toEqual([])
  })

  it('announces a booking once when an unknown outcome is settled by a normal booking', async () => {
    const s = setup({ rooms: [parkingRoom(1)], startMs: slot.opensAt + 1000 })
    s.office.takeRoom(1, bookingSlot('2026-11-30', config))
    s.office.failNextReserveWithNetworkError({ stored: false })
    // Pre-checks of both open days pass; the verification after the failed reserve does not.
    s.office.failNextCalls(1, () => new NetworkError('reset'), 'reservations', 2)
    const result = await watchCancellations(s.deps, {
      ...base,
      date: null,
      stopAt: slot.opensAt + 1000 + 120000,
    })
    expect(result.booked).toEqual([`${DATE} P1`])
    expect(s.notifier.sent).toHaveLength(1)
  })

  it('notifies once and rethrows when the session expires in round 2', async () => {
    const s = setup({
      rooms: [parkingRoom(1)],
      startMs: slot.opensAt + 1000,
      onSleep: (n) => {
        if (n === 1) s.office.failNextCalls(1, () => new SessionExpiredError('expired'))
      },
    })
    s.office.takeRoom(1, slot)
    const startMs = s.clock.now()
    await expect(watchCancellations(s.deps, { ...base, date: DATE })).rejects.toBeInstanceOf(
      SessionExpiredError,
    )
    expect(s.notifier.sent).toEqual([
      { title: 'Session expired', message: 'Run garaje --login and start the watch again' },
    ])
    expect(s.clock.now()).toBe(startMs + 30000)
  })

  it('rethrows the session error even when the notification fails', async () => {
    const s = setup({
      startMs: slot.opensAt + 1000,
      notifier: {
        notify: async () => {
          throw new Error('no notification daemon')
        },
      },
    })
    s.office.failNextCalls(1, () => new SessionExpiredError('expired'))
    await expect(watchCancellations(s.deps, { ...base, date: DATE })).rejects.toBeInstanceOf(
      SessionExpiredError,
    )
    expect(s.logger.lines.at(-1)).toBe(
      'Could not send the "Session expired" notification: Error: no notification daemon',
    )
  })

  it.each([
    ['an Error', () => new Error(`${'x'.repeat(120)}\nsecond line`), 'x'.repeat(100)],
    ['a short message', () => new TypeError('boom'), 'boom'],
    ['a thrown string', () => /** @type {any} */ ('plain\nrest'), 'plain'],
  ])(
    'announces that the watch stopped on an unexpected error (%s) and rethrows it',
    async (_name, make, shown) => {
      const s = setup({ startMs: slot.opensAt + 1000 })
      s.office.failNextCalls(1, make)
      await expect(watchCancellations(s.deps, { ...base, date: DATE })).rejects.toBeDefined()
      expect(s.notifier.sent).toEqual([{ title: 'Watch stopped', message: shown }])
    },
  )

  it('rethrows the original error when the Watch stopped notification fails', async () => {
    const s = setup({
      startMs: slot.opensAt + 1000,
      notifier: {
        notify: async () => {
          throw new Error('no notification daemon')
        },
      },
    })
    s.office.failNextCalls(1, () => new Error('boom'))
    await expect(watchCancellations(s.deps, { ...base, date: DATE })).rejects.toThrow('boom')
    expect(s.logger.lines.at(-1)).toBe(
      'Could not send the "Watch stopped" notification: Error: no notification daemon',
    )
  })
})
