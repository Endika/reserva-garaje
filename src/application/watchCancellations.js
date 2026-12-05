import { bookingSlot, openDates } from '../domain/time.js'
import { existingParking, attemptBooking, loadCandidates } from './bookParking.js'
import { NetworkError, SessionExpiredError } from './errors.js'

/**
 * @param {{gateway: import('./ports.js').ReservationGateway, clock: import('./ports.js').Clock, logger: import('./ports.js').Logger, notifier: import('./ports.js').Notifier}} deps
 * @param {{config: import('../domain/types.js').Config, userId: number, date: string|null, everySeconds: number, dryRun: boolean, stopAt: number|null}} input
 * @returns {Promise<{booked:string[], held:boolean}>}
 */
export async function watchCancellations({ gateway, clock, logger, notifier }, input) {
  const { config, userId, date, everySeconds, dryRun, stopAt } = input
  /** @type {string[]} */
  const booked = []
  /** Days whose booking request may have gone through without us seeing the answer. */
  const unconfirmed = new Set()
  /** Days a dry run already reported, so later rounds do not repeat them. */
  const reported = new Set()
  let held = false

  /** @returns {Promise<boolean>} true when this booking ends an explicit-date watch */
  const record = async (/** @type {string} */ day, /** @type {string|undefined} */ room) => {
    booked.push(`${day} ${room}`)
    if (dryRun) reported.add(day)
    else
      await notifier.notify(
        'Parking space booked',
        `${room} on ${day} ${config.start}-${config.end}`,
      )
    return date !== null
  }

  /** @returns {Promise<boolean>} true when an explicit-date watch is over */
  const round = async () => {
    const dates = date !== null ? [date] : openDates(clock.now(), config)
    for (const day of dates) {
      const slot = bookingSlot(day, config)
      // The clock moves during the awaits below, so a day listed as open can start under us.
      if (slot.start <= clock.now()) {
        if (date !== null) return true
        continue
      }
      if (slot.opensAt > clock.now() || reported.has(day)) continue
      const existing = await existingParking({ gateway }, { config, userId, slot })
      if (existing) {
        if (unconfirmed.delete(day)) {
          if (await record(day, existing.room.name)) return true
          continue
        }
        if (date === null) continue
        logger.info(`Already holding parking ${existing.room.name} on ${day}`)
        held = true
        return true
      }
      const candidates = await loadCandidates({ gateway }, { config, slot })
      const free = candidates.filter((c) => c.free).map((c) => c.name)
      logger.info(`${day}: ${free.length} free${free.length > 0 ? ` (${free.join(', ')})` : ''}`)
      const outcome = await attemptBooking(
        { gateway, logger },
        { config, userId, slot, candidates, dryRun },
      )
      if (outcome.booked) {
        unconfirmed.delete(day)
        if (await record(day, outcome.room)) return true
      } else if (outcome.unknownOutcome || outcome.networkError) {
        unconfirmed.add(day)
      }
    }
    return false
  }

  try {
    while (stopAt === null || clock.now() < stopAt) {
      try {
        if (await round()) return { booked, held }
      } catch (error) {
        if (!(error instanceof NetworkError)) throw error
        logger.info(`Network error; retrying next round: ${error.message}`)
      }
      await clock.sleep(everySeconds * 1000)
    }
  } catch (error) {
    const [title, message] =
      error instanceof SessionExpiredError
        ? ['Session expired', 'Run garaje --login and start the watch again']
        : [
            'Watch stopped',
            String(error instanceof Error ? error.message : error)
              .split('\n')[0]
              .slice(0, 100),
          ]
    try {
      await notifier.notify(title, message)
    } catch (notifyError) {
      logger.info(`Could not send the "${title}" notification: ${notifyError}`)
    }
    throw error
  }
  return { booked, held }
}
