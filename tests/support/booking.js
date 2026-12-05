import { bookingSlot } from '../../src/domain/time.js'
import { makeConfig } from './config.js'
import { createFakeIoffice } from './fakeIoffice.js'
import { createFakeClock, createMemoryLogger, createRecordingNotifier } from './fakes.js'
import { DATE, USER, parkingRoom } from './office.js'

/**
 * @param {{
 *   rooms?: any[], config?: import('../../src/domain/types.js').Config, startOffsetMs?: number,
 *   serverLeadMinutes?: number, serverOffsetMs?: number, shapes?: any[],
 * }} options
 */
export function setup({
  rooms = [parkingRoom(1), parkingRoom(2)],
  config = makeConfig(),
  startOffsetMs = 0,
  serverLeadMinutes,
  serverOffsetMs,
  shapes,
} = {}) {
  const slot = bookingSlot(DATE, config)
  const clock = createFakeClock(slot.opensAt + startOffsetMs)
  const office = createFakeIoffice({
    rooms,
    shapes,
    clock,
    leadMinutes: serverLeadMinutes ?? config.parking.leadMinutes,
    serverOffsetMs,
  })
  const notifier = createRecordingNotifier()
  const logger = createMemoryLogger()
  const deps = { gateway: office.gateway, clock, logger, notifier }
  return { slot, clock, office, notifier, logger, deps, config }
}

export const input = (/** @type {ReturnType<typeof setup>} */ s, extra = {}) => ({
  config: s.config,
  userId: USER,
  date: DATE,
  dryRun: false,
  ...extra,
})
