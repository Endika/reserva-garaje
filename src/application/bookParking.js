import { bookingSlot, formatLocal } from '../domain/time.js'
import { selectCandidates } from '../domain/candidates.js'
import { NetworkError } from './errors.js'

const DAY_MS = 86400000
export const LEAD_TIME_GRACE_MS = 20000
const EARLY_STOP_MS = 5000

/**
 * @param {{gateway: import('./ports.js').ReservationGateway}} deps
 * @param {{config: import('../domain/types.js').Config, slot: import('../domain/types.js').Slot}} input
 * @returns {Promise<import('../domain/types.js').Candidate[]>}
 */
export async function loadCandidates({ gateway }, { config, slot }) {
  const { floorIds, minLengthM, minWidthM } = config.parking
  const rooms = await gateway.rooms(floorIds)
  // Stryker disable next-line ArrayDeclaration: junk shapes are ignored when no minimum is set
  const shapes = minLengthM !== null || minWidthM !== null ? await gateway.shapes(floorIds) : []
  return selectCandidates(rooms, shapes, config.parking, slot)
}

/**
 * @param {{gateway: import('./ports.js').ReservationGateway}} deps
 * @param {{config: import('../domain/types.js').Config, userId: number, slot: import('../domain/types.js').Slot}} input
 * @returns {Promise<import('../domain/types.js').Reservation|null>}
 */
export async function existingParking({ gateway }, { config, userId, slot }) {
  const found = await gateway.reservations(userId, slot.start - DAY_MS, slot.end + DAY_MS)
  return (
    found.find(
      (r) =>
        r.room.typeId === config.parking.roomTypeId && r.start < slot.end && r.end > slot.start,
    ) ?? null
  )
}

/**
 * @param {{gateway: import('./ports.js').ReservationGateway, logger: import('./ports.js').Logger}} deps
 * @param {{config: import('../domain/types.js').Config, userId: number, slot: import('../domain/types.js').Slot, candidates: import('../domain/types.js').Candidate[], dryRun: boolean}} input
 * @returns {Promise<{booked:boolean, room?:string, leadTimeClosed:boolean, refusedIds:number[], networkError:boolean, unknownOutcome:boolean}>}
 */
export async function attemptBooking(
  { gateway, logger },
  { config, userId, slot, candidates, dryRun },
) {
  /** @type {number[]} */
  const refusedIds = []
  let networkError = false
  const outcome = (
    /** @type {Partial<{booked:boolean, room:string, leadTimeClosed:boolean, unknownOutcome:boolean}>} */ o,
  ) => ({
    booked: false,
    leadTimeClosed: false,
    unknownOutcome: false,
    ...o,
    refusedIds,
    networkError,
  })
  for (const candidate of candidates) {
    if (!candidate.free) continue
    if (dryRun) {
      logger.info(`Dry run: would book ${candidate.name}`)
      return outcome({ booked: true, room: candidate.name })
    }
    try {
      const result = await gateway.reserve({
        userId,
        roomId: candidate.id,
        centerId: config.parking.centerId,
        slot,
      })
      if (result.ok) return outcome({ booked: true, room: candidate.name })
      if (/Max_Lead_Time/i.test(result.code)) return outcome({ leadTimeClosed: true })
      logger.info(`${candidate.name} refused: ${result.code}`)
      refusedIds.push(candidate.id)
    } catch (error) {
      if (!(error instanceof NetworkError)) throw error
      networkError = true
      logger.info(`Network error booking ${candidate.name}; checking whether it went through`)
      try {
        const found = await existingParking({ gateway }, { config, userId, slot })
        if (found) return outcome({ booked: true, room: found.room.name })
      } catch (checkError) {
        if (!(checkError instanceof NetworkError)) throw checkError
        logger.info('Could not verify the reservation; outcome unknown')
        return outcome({ unknownOutcome: true })
      }
    }
  }
  return outcome({})
}

/**
 * @param {{gateway: import('./ports.js').ReservationGateway, clock: import('./ports.js').Clock, logger: import('./ports.js').Logger, notifier: import('./ports.js').Notifier}} deps
 * @param {{config: import('../domain/types.js').Config, userId: number, date: string, dryRun: boolean, preloaded?: import('../domain/types.js').Candidate[]}} input
 * @returns {Promise<{booked:boolean, room?:string, already:boolean}>}
 */
export async function bookParking({ gateway, clock, logger, notifier }, input) {
  const { config, userId, date, dryRun, preloaded } = input
  const slot = bookingSlot(date, config)
  // A preloaded list means the caller already checked, and the first request must be the booking itself.
  if (preloaded === undefined) {
    const existing = await existingParking({ gateway }, { config, userId, slot })
    if (existing) {
      logger.info(`Already holding parking ${existing.room.name} on ${date}`)
      return { booked: true, already: true, room: existing.room.name }
    }
  }

  const deadline = clock.now() + config.retryWindowSeconds * 1000
  let candidates = preloaded ?? (await loadCandidates({ gateway }, { config, slot }))
  /** @type {Set<number>} */
  const refused = new Set()
  const usableOf = () => candidates.filter((c) => c.free && !refused.has(c.id))
  const booked = async (/** @type {string|undefined} */ room) => {
    if (!dryRun) {
      const what = `${room} on ${date} ${config.start}-${config.end}`
      logger.info(`Booked parking ${what}`)
      await notifier.notify('Parking space booked', what)
    }
    return { booked: true, already: false, room }
  }
  let unknownOutcome = false

  while (clock.now() < deadline) {
    if (unknownOutcome) {
      try {
        const found = await existingParking({ gateway }, { config, userId, slot })
        if (found) return await booked(found.room.name)
      } catch (error) {
        if (!(error instanceof NetworkError)) throw error
        await clock.sleep(500)
        continue
      }
    }
    let usable = usableOf()
    if (usable.length === 0) {
      logger.info('No free parking space; refreshing in 1 s')
      await clock.sleep(1000)
      candidates = await loadCandidates({ gateway }, { config, slot })
      usable = usableOf()
      if (usable.length === 0) break
    }
    const outcome = await attemptBooking(
      { gateway, logger },
      { config, userId, slot, candidates: usable, dryRun },
    )
    if (outcome.booked) return await booked(outcome.room)
    unknownOutcome = outcome.unknownOutcome
    if (outcome.networkError) await clock.sleep(500)
    if (outcome.leadTimeClosed) {
      if (clock.now() > slot.opensAt + LEAD_TIME_GRACE_MS) break
      if (clock.now() < slot.opensAt - EARLY_STOP_MS) {
        logger.info(`Booking window opens ${formatLocal(slot.opensAt, config.timeZone)}`)
        break
      }
      await clock.sleep(250)
    } else {
      for (const id of outcome.refusedIds) refused.add(id)
    }
  }

  logger.info(`No parking space booked for ${date}`)
  await notifier.notify('Parking booking failed', `No parking space booked for ${date}`)
  return { booked: false, already: false }
}
