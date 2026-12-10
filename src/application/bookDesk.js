import { bookingSlot } from '../domain/time.js'
import { LEAD_TIME_GRACE_MS } from './bookParking.js'
import { NetworkError } from './errors.js'

const HALF_DAY_MS = 43200000
const MAX_ATTEMPTS = 20

/**
 * @param {{gateway: import('./ports.js').ReservationGateway, clock: import('./ports.js').Clock, logger: import('./ports.js').Logger, notifier: import('./ports.js').Notifier}} deps
 * @param {{config: import('../domain/types.js').Config, userId: number, date: string, dryRun: boolean}} input
 * @returns {Promise<{booked:boolean, already:boolean, skipped:boolean}>}
 */
export async function bookDesk(
  { gateway, clock, logger, notifier },
  { config, userId, date, dryRun },
) {
  const desk = config.desk
  if (desk === null) return { booked: true, already: false, skipped: true }
  const slot = bookingSlot(date, config)
  const holdsDesk = async () =>
    (await gateway.reservations(userId, slot.start - HALF_DAY_MS, slot.end + HALF_DAY_MS)).some(
      (r) => r.room.id === desk.roomId && r.start < slot.end && r.end > slot.start,
    )

  if (await holdsDesk()) {
    logger.info(`Already holding desk ${desk.name} on ${date}`)
    return { booked: true, already: true, skipped: false }
  }
  if (dryRun) {
    logger.info(`Dry run: would book desk ${desk.name} on ${date}`)
    return { booked: true, already: false, skipped: false }
  }

  const success = async () => {
    logger.info(`Booked desk ${desk.name} on ${date}`)
    await notifier.notify('Desk booked', `${desk.name} on ${date}`)
    return { booked: true, already: false, skipped: false }
  }
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      const result = await gateway.reserve({
        userId,
        roomId: desk.roomId,
        centerId: config.parking.centerId,
        slot,
      })
      if (result.ok) return await success()
      logger.info(`${desk.name} refused: ${result.code}`)
      if (!/Max_Lead_Time/i.test(result.code) || clock.now() > slot.opensAt + LEAD_TIME_GRACE_MS)
        break
    } catch (error) {
      if (!(error instanceof NetworkError)) throw error
      if (await holdsDesk()) return await success()
    }
    await clock.sleep(500)
  }

  logger.info(`Could not book desk ${desk.name} on ${date}`)
  await notifier.notify('Desk booking failed', `Could not book ${desk.name} on ${date}`)
  return { booked: false, already: false, skipped: false }
}
