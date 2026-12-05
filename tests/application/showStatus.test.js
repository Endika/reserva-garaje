import { describe, expect, it } from 'vitest'
import { showStatus } from '../../src/application/showStatus.js'
import { bookingSlot } from '../../src/domain/time.js'
import { config, reserve, setup } from '../support/operations.js'
import { DATE, USER, parkingRoom } from '../support/office.js'

describe('showStatus', () => {
  const slot = bookingSlot(DATE, config)

  it.each([
    {
      taken: [1],
      rooms: [1, 2],
      flags: [
        ['P1', false],
        ['P2', true],
      ],
      log: '2 candidates, free: P2',
    },
    {
      taken: [2],
      rooms: [1, 2, 3],
      flags: [
        ['P1', true],
        ['P2', false],
        ['P3', true],
      ],
      log: '3 candidates, free: P1, P3',
    },
    { taken: [1], rooms: [1], flags: [['P1', false]], log: '1 candidates, free: none' },
  ])(
    'lists candidates with free flags and logs them ($log)',
    async ({ taken, rooms, flags, log }) => {
      const s = setup({ rooms: rooms.map((id) => parkingRoom(id)), startMs: slot.opensAt })
      for (const id of taken) s.office.takeRoom(id, slot)
      const result = await showStatus(s.deps, { config, userId: USER, date: DATE })
      expect(result.already).toBeNull()
      expect(result.candidates.map((c) => [c.name, c.free])).toEqual(flags)
      expect(s.logger.lines).toEqual([`${DATE}: ${log}`])
    },
  )

  it('returns the held room without loading candidates', async () => {
    const s = setup({ startMs: slot.opensAt })
    reserve(s, 1, 2, slot)
    const result = await showStatus(s.deps, { config, userId: USER, date: DATE })
    expect(result).toEqual({ already: 'P2', candidates: [] })
    expect(s.logger.lines).toEqual([`Already holding parking P2 on ${DATE}`])
    expect(s.office.roomsCalls()).toBe(0)
  })
})
