import { makeConfig } from './config.js'
import { createFakeIoffice } from './fakeIoffice.js'
import { createFakeClock, createMemoryLogger, createRecordingNotifier } from './fakes.js'
import { USER, parkingRoom } from './office.js'

export const DAY_MS = 86400000
export const config = makeConfig()

/**
 * @param {{
 *   rooms?: any[], startMs: number, onSleep?: (n:number)=>void, onRoomsCall?: () => void,
 *   unfilteredReservations?: boolean, notifier?: import('../../src/application/ports.js').Notifier,
 * }} options
 */
export function setup({
  rooms = [parkingRoom(1), parkingRoom(2)],
  startMs,
  onSleep,
  onRoomsCall,
  unfilteredReservations,
  notifier: custom,
}) {
  const clock = createFakeClock(startMs, onSleep)
  const office = createFakeIoffice({
    rooms,
    clock,
    leadMinutes: config.parking.leadMinutes,
    onRoomsCall,
    unfilteredReservations,
  })
  const recorder = createRecordingNotifier()
  const notifier = custom ?? recorder
  const logger = createMemoryLogger()
  return {
    clock,
    office,
    notifier: recorder,
    logger,
    deps: { gateway: office.gateway, clock, logger, notifier },
  }
}

export const reserve = (
  /** @type {ReturnType<typeof setup>} */ s,
  /** @type {number} */ id,
  /** @type {number} */ roomId,
  /** @type {{start:number,end:number}} */ slot,
  checkedIn = false,
) =>
  s.office.stored.push({
    id,
    userId: USER,
    roomId,
    centerId: 20,
    start: slot.start,
    end: slot.end,
    checkedIn,
  })
