import { bookingSlot, openDates } from '../domain/time.js';
import { existingParking, attemptBooking, loadCandidates } from './bookParking.js';
import { NetworkError, SessionExpiredError } from './errors.js';

/**
 * @param {{gateway: import('./ports.js').ReservationGateway, clock: import('./ports.js').Clock, logger: import('./ports.js').Logger, notifier: import('./ports.js').Notifier}} deps
 * @param {{config: import('../domain/types.js').Config, userId: number, date: string|null, everySeconds: number, dryRun: boolean, stopAt: number|null}} input
 * @returns {Promise<{booked:string[]}>}
 */
export async function watchCancellations({ gateway, clock, logger, notifier }, input) {
  const { config, userId, date, everySeconds, dryRun, stopAt } = input;
  /** @type {string[]} */
  const booked = [];

  /** @returns {Promise<boolean>} true when an explicit-date watch is over */
  const round = async () => {
    const dates = date !== null ? [date] : openDates(clock.now(), config);
    for (const day of dates) {
      const slot = bookingSlot(day, config);
      if (slot.start <= clock.now()) return true;
      if (slot.opensAt > clock.now()) continue;
      const existing = await existingParking({ gateway }, { config, userId, slot });
      if (existing) {
        if (date === null) continue;
        logger.info(`Already holding parking ${existing.room.name} on ${day}`);
        return true;
      }
      const candidates = await loadCandidates({ gateway }, { config, slot });
      const free = candidates.filter((c) => c.free).map((c) => c.name);
      logger.info(`${day}: ${free.length} free${free.length > 0 ? ` (${free.join(', ')})` : ''}`);
      const outcome = await attemptBooking({ gateway, logger }, { config, userId, slot, candidates, dryRun });
      if (!outcome.booked) continue;
      booked.push(`${day} ${outcome.room}`);
      if (!dryRun) {
        await notifier.notify('Parking space booked', `${outcome.room} on ${day} ${config.start}-${config.end}`);
      }
      if (date !== null) return true;
    }
    return false;
  };

  try {
    while (stopAt === null || clock.now() < stopAt) {
      try {
        if (await round()) return { booked };
      } catch (error) {
        if (!(error instanceof NetworkError)) throw error;
        logger.info(`Network error; retrying next round: ${error.message}`);
      }
      await clock.sleep(everySeconds * 1000);
    }
  } catch (error) {
    if (error instanceof SessionExpiredError) {
      await notifier.notify('Session expired', 'Run garaje --login and start the watch again');
    }
    throw error;
  }
  return { booked };
}
