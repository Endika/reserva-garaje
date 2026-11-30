import { ymd, zonedMs } from '../domain/time.js';
import { NetworkError } from './errors.js';

const HOUR_MS = 3600000;
const RETRY_MS = 60000;

/**
 * @param {{gateway: import('./ports.js').ReservationGateway, clock: import('./ports.js').Clock, logger: import('./ports.js').Logger, notifier: import('./ports.js').Notifier}} deps
 * @param {{config: import('../domain/types.js').Config, userId: number, maxMinutes: number}} input
 * @returns {Promise<{done:string[], pending:string[]}>}
 */
export async function checkIn({ gateway, clock, logger, notifier }, { config, userId, maxMinutes }) {
  const from = zonedMs(ymd(clock.now(), config.timeZone), '00:00', config.timeZone);
  // 36 h lands inside the next local day even on 23 h and 25 h days.
  const to = zonedMs(ymd(from + 36 * HOUR_MS, config.timeZone), '00:00', config.timeZone);
  const today = (await gateway.reservations(userId, from, to)).filter((r) => r.start < to && r.end > from);
  if (today.length === 0) {
    logger.info('No reservations today');
    return { done: [], pending: [] };
  }

  /** @type {string[]} */
  const done = [];
  let pending = [];
  for (const reservation of today) {
    if (reservation.checkedIn) logger.info(`${reservation.room.name} already checked in`);
    else pending.push(reservation);
  }

  const limit = clock.now() + maxMinutes * 60000;
  while (pending.length > 0 && clock.now() < limit) {
    const stillPending = [];
    for (const reservation of pending) {
      try {
        const result = await gateway.checkIn(reservation.id);
        if (result.ok) {
          logger.info(`Checked in ${reservation.room.name}`);
          done.push(reservation.room.name);
          continue;
        }
        logger.info(`Check-in of ${reservation.room.name} refused: ${result.code}`);
      } catch (error) {
        if (!(error instanceof NetworkError)) throw error;
        logger.info(`Network error checking in ${reservation.room.name}`);
      }
      stillPending.push(reservation);
    }
    pending = stillPending;
    if (pending.length > 0) {
      if (clock.now() + RETRY_MS >= limit) break;
      await clock.sleep(RETRY_MS);
    }
  }

  const pendingNames = pending.map((r) => r.room.name);
  if (pendingNames.length > 0) await notifier.notify('Check-in failed', pendingNames.join(', '));
  if (done.length > 0) await notifier.notify('Check-in done', done.join(', '));
  return { done, pending: pendingNames };
}
