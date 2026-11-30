import { bookingSlot, formatLocal, nextTargetDate } from '../domain/time.js';
import { bookDesk } from './bookDesk.js';
import { bookParking, existingParking, loadCandidates } from './bookParking.js';

const PREPARE_EARLY_MS = 600000;
const FIRE_MARGIN_MS = 150;

/**
 * @param {{gateway: import('./ports.js').ReservationGateway, clock: import('./ports.js').Clock, logger: import('./ports.js').Logger, notifier: import('./ports.js').Notifier}} deps
 * @param {{config: import('../domain/types.js').Config, date: string|null, now: boolean, dryRun: boolean}} input
 * @returns {Promise<0|1>}
 */
export async function runScheduledBooking(deps, { config, date: requested, now, dryRun }) {
  const { gateway, clock, logger } = deps;
  const date = requested ?? nextTargetDate(clock.now(), config);
  const slot = bookingSlot(date, config);
  logger.info(`Target ${date}, booking opens ${formatLocal(slot.opensAt, config.timeZone)}`);

  if (!now && clock.now() < slot.opensAt - PREPARE_EARLY_MS) {
    logger.info('Waiting until 10 minutes before opening');
    await clock.sleep(slot.opensAt - PREPARE_EARLY_MS - clock.now());
  }

  const user = await gateway.currentUser();
  const offset = await gateway.serverOffsetMs();
  logger.info(`User ${user.name} (${user.id}), server offset ${offset} ms`);

  // Everything but the booking request itself happens before the final wait.
  /** @type {import('../domain/types.js').Candidate[]|undefined} */
  let preloaded;
  const existing = await existingParking({ gateway }, { config, userId: user.id, slot });
  if (!existing) {
    preloaded = await loadCandidates({ gateway }, { config, slot });
    const free = preloaded.filter((c) => c.free).map((c) => c.name);
    logger.info(`${preloaded.length} candidates, free: ${free.join(', ') || 'none'}`);
  }

  if (!now) {
    const fireAt = slot.opensAt - Math.max(0, offset) + FIRE_MARGIN_MS;
    if (fireAt > clock.now()) {
      logger.info(`Waiting ${fireAt - clock.now()} ms until opening`);
      await clock.sleep(fireAt - clock.now());
    }
  }

  const input = { config, userId: user.id, date, dryRun };
  const parking = await bookParking(deps, { ...input, preloaded });
  const desk = await bookDesk(deps, input);
  return parking.booked && desk.booked ? 0 : 1;
}
