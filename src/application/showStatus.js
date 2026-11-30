import { bookingSlot } from '../domain/time.js';
import { existingParking, loadCandidates } from './bookParking.js';

/**
 * @param {{gateway: import('./ports.js').ReservationGateway, logger: import('./ports.js').Logger}} deps
 * @param {{config: import('../domain/types.js').Config, userId: number, date: string}} input
 * @returns {Promise<{already:string|null, candidates:import('../domain/types.js').Candidate[]}>}
 */
export async function showStatus({ gateway, logger }, { config, userId, date }) {
  const slot = bookingSlot(date, config);
  const existing = await existingParking({ gateway }, { config, userId, slot });
  if (existing) {
    logger.info(`Already holding parking ${existing.room.name} on ${date}`);
    return { already: existing.room.name, candidates: [] };
  }
  const candidates = await loadCandidates({ gateway }, { config, slot });
  const free = candidates.filter((c) => c.free).map((c) => c.name);
  logger.info(`${date}: ${candidates.length} candidates, free: ${free.length > 0 ? free.join(', ') : 'none'}`);
  return { already: null, candidates };
}
