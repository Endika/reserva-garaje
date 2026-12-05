import { checkIn } from '../application/checkIn.js'
import { runScheduledBooking } from '../application/scheduledBooking.js'
import { showStatus } from '../application/showStatus.js'
import { watchCancellations } from '../application/watchCancellations.js'
import { nextTargetDate } from '../domain/time.js'

/**
 * @param {{
 *   gateway: import('../application/ports.js').ReservationGateway,
 *   session: import('../application/ports.js').SessionProvider,
 *   clock: import('../application/ports.js').Clock,
 *   logger: import('../application/ports.js').Logger,
 *   notifier: import('../application/ports.js').Notifier,
 * }} ports
 * @param {import('../domain/types.js').Config} config
 * @param {ReturnType<typeof import('./args.js').parseArgs>} args
 * @returns {Promise<number>}
 */
export async function runCommand({ gateway, session, clock, logger, notifier }, config, args) {
  const deps = { gateway, clock, logger, notifier }
  switch (args.command) {
    case 'login':
      await session.token({ allowLogin: true })
      logger.info('Session OK')
      return 0
    case 'status': {
      const user = await gateway.currentUser()
      const date = args.date ?? nextTargetDate(clock.now(), config)
      await showStatus(deps, { config, userId: user.id, date })
      return 0
    }
    case 'book':
      return runScheduledBooking(deps, {
        config,
        date: args.date,
        now: args.now,
        dryRun: args.dryRun,
      })
    case 'watch': {
      const user = await gateway.currentUser()
      const result = await watchCancellations(deps, {
        config,
        userId: user.id,
        date: args.date,
        everySeconds: args.everySeconds,
        dryRun: args.dryRun,
        stopAt: null,
      })
      return result.booked.length > 0 || result.held ? 0 : 1
    }
    case 'checkin': {
      const user = await gateway.currentUser()
      const result = await checkIn(deps, { config, userId: user.id, maxMinutes: args.maxMinutes })
      return result.pending.length > 0 ? 1 : 0
    }
    default:
      throw new Error(`Command ${args.command} is handled before dispatch`)
  }
}
