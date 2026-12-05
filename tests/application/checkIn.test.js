import { describe, expect, it } from 'vitest'
import { NetworkError, SessionExpiredError } from '../../src/application/errors.js'
import { checkIn } from '../../src/application/checkIn.js'
import { bookingSlot, zonedMs } from '../../src/domain/time.js'
import { DAY_MS, config, reserve, setup } from '../support/operations.js'
import { DATE, USER } from '../support/office.js'

describe('checkIn', () => {
  const slot = bookingSlot(DATE, config)
  const startMs = slot.start + 5 * 60000
  const input = (maxMinutes = 2) => ({ config, userId: USER, maxMinutes })

  it('checks in only the pending reservation of the day', async () => {
    const s = setup({ startMs })
    reserve(s, 1, 1, slot, true)
    reserve(s, 2, 2, slot)
    reserve(s, 3, 1, bookingSlot('2026-12-03', config))
    const result = await checkIn(s.deps, input())
    expect(result).toEqual({ done: ['P2'], pending: [] })
    expect(s.office.checkInCalls).toEqual([2])
    expect(s.notifier.sent).toEqual([{ title: 'Check-in done', message: 'P2' }])
    expect(s.logger.lines).toEqual(['P1 already checked in', 'Checked in P2'])
  })

  it('joins several checked-in rooms in the notification', async () => {
    const s = setup({ startMs })
    reserve(s, 1, 1, slot)
    reserve(s, 2, 2, slot)
    await checkIn(s.deps, input())
    expect(s.notifier.sent).toEqual([{ title: 'Check-in done', message: 'P1, P2' }])
  })

  it('drops reservations outside the local day even if the gateway returns them', async () => {
    const s = setup({ startMs, unfilteredReservations: true })
    const midnight = zonedMs(DATE, '00:00', config.timeZone)
    reserve(s, 1, 1, { start: midnight - 3600000, end: midnight })
    reserve(s, 2, 2, { start: midnight + DAY_MS, end: midnight + DAY_MS + 3600000 })
    reserve(s, 3, 1, slot)
    const result = await checkIn(s.deps, input())
    expect(result).toEqual({ done: ['P1'], pending: [] })
    expect(s.office.checkInCalls).toEqual([3])
  })

  it.each([
    {
      name: '25-hour day finds a late-evening reservation',
      day: '2026-10-25',
      slot: ['23:10', '23:50'],
      found: true,
    },
    {
      name: '23-hour day leaves out the next day just after midnight',
      day: '2027-03-28',
      slot: ['00:10', '00:50'],
      found: false,
      next: true,
    },
  ])(
    'uses the real local day length on a DST change: $name',
    async ({ day, slot: [from, to], found, next }) => {
      const target = next ? '2027-03-29' : day
      const s = setup({ startMs: zonedMs(day, '12:00', config.timeZone) })
      reserve(s, 1, 1, {
        start: zonedMs(target, /** @type {string} */ (from), config.timeZone),
        end: zonedMs(target, /** @type {string} */ (to), config.timeZone),
      })
      const result = await checkIn(s.deps, input())
      expect(result.done).toEqual(found ? ['P1'] : [])
    },
  )

  it('queries the whole local day', async () => {
    const s = setup({ startMs })
    await checkIn(s.deps, input())
    const from = zonedMs(DATE, '00:00', config.timeZone)
    expect(s.office.reservationQueries).toEqual([{ from, to: from + DAY_MS }])
  })

  it('says so and stays silent when there is nothing today', async () => {
    const s = setup({ startMs })
    const result = await checkIn(s.deps, input())
    expect(result).toEqual({ done: [], pending: [] })
    expect(s.logger.lines).toEqual(['No reservations today'])
    expect(s.notifier.sent).toEqual([])
  })

  it('retries every minute until the check-in is accepted', async () => {
    const s = setup({ startMs })
    reserve(s, 1, 1, slot)
    s.office.refuseCheckInUntil(startMs + 180000)
    const result = await checkIn(s.deps, input(10))
    expect(result).toEqual({ done: ['P1'], pending: [] })
    expect(s.office.checkInCalls).toEqual([1, 1, 1, 1])
    expect(s.clock.now()).toBe(startMs + 180000)
    expect(s.logger.lines).toEqual([
      'Check-in of P1 refused: reservations.error.Too_Early',
      'Check-in of P1 refused: reservations.error.Too_Early',
      'Check-in of P1 refused: reservations.error.Too_Early',
      'Checked in P1',
    ])
    expect(s.notifier.sent).toEqual([{ title: 'Check-in done', message: 'P1' }])
  })

  it('gives up at maxMinutes without a wasted last wait', async () => {
    const s = setup({ startMs })
    reserve(s, 1, 1, slot)
    reserve(s, 2, 2, slot)
    s.office.refuseCheckInUntil(startMs + 3600000)
    const result = await checkIn(s.deps, input())
    expect(result).toEqual({ done: [], pending: ['P1', 'P2'] })
    expect(s.office.checkInCalls).toEqual([1, 2, 1, 2])
    expect(s.clock.now()).toBe(startMs + 60000)
    expect(s.notifier.sent).toEqual([{ title: 'Check-in failed', message: 'P1, P2' }])
  })

  it('makes no attempt when maxMinutes is zero', async () => {
    const s = setup({ startMs })
    reserve(s, 1, 1, slot)
    const result = await checkIn(s.deps, input(0))
    expect(result).toEqual({ done: [], pending: ['P1'] })
    expect(s.office.checkInCalls).toEqual([])
  })

  it('notifies failure then success when only one reservation gets through', async () => {
    const s = setup({ startMs })
    reserve(s, 1, 1, slot)
    reserve(s, 2, 2, slot)
    s.office.refuseCheckInUntil(startMs + 3600000, [1])
    const result = await checkIn(s.deps, input(1))
    expect(result).toEqual({ done: ['P2'], pending: ['P1'] })
    expect(s.notifier.sent).toEqual([
      { title: 'Check-in failed', message: 'P1' },
      { title: 'Check-in done', message: 'P2' },
    ])
  })

  it('keeps going after a network error', async () => {
    const s = setup({ startMs })
    reserve(s, 1, 1, slot)
    s.office.failNextCalls(1, () => new NetworkError('reset'), 'checkIn')
    const result = await checkIn(s.deps, input(5))
    expect(result).toEqual({ done: ['P1'], pending: [] })
    expect(s.clock.now()).toBe(startMs + 60000)
    expect(s.logger.lines).toEqual(['Network error checking in P1', 'Checked in P1'])
  })

  it('does not swallow other errors', async () => {
    const s = setup({ startMs })
    reserve(s, 1, 1, slot)
    s.office.failNextCalls(1, () => new SessionExpiredError('expired'), 'checkIn')
    await expect(checkIn(s.deps, input(5))).rejects.toBeInstanceOf(SessionExpiredError)
  })
})
