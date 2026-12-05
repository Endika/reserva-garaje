import { askText } from '../application/prompts.js'
import { askConnection, setupWizard } from '../application/setupWizard.js'
import { ConfigError, parseConnection } from '../domain/config.js'

/**
 * @typedef {ReturnType<typeof parseConnection>} Connection
 * @typedef {{
 *   store: {path:string, exists():boolean, save(config:import('../domain/types.js').Config):void},
 *   prompter: import('../application/ports.js').Prompter,
 *   say: (text:string) => void,
 *   logger: import('../application/ports.js').Logger,
 *   connect: (connection:Connection) => Promise<{
 *     directory: import('../application/ports.js').DirectoryGateway,
 *     gateway: import('../application/ports.js').ReservationGateway,
 *   }>,
 *   needsRestart: (connection:Connection) => boolean,
 *   restart: (connection:Connection) => number,
 * }} InitPorts
 */

/** Set by the restarted child so the person is not asked to confirm twice. */
export const OVERWRITE_CONFIRMED = 'GARAJE_INIT_OVERWRITE_CONFIRMED'

/**
 * @param {string} text
 * @returns {unknown}
 */
function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    throw new ConfigError(['GARAJE_INIT_CONNECTION: not valid JSON'])
  }
}

/**
 * @param {InitPorts} ports
 * @param {Record<string,string|undefined>} env
 * @returns {Promise<number>}
 */
export async function runInit(
  { store, prompter, say, logger, connect, needsRestart, restart },
  env,
) {
  if (store.exists() && !env[OVERWRITE_CONFIRMED]) {
    const answer = String(
      await askText(
        { prompter },
        `A configuration already exists at ${store.path}. Overwrite it? (y/N)`,
        {
          parse: (raw) => raw.toLowerCase(),
        },
      ),
    )
    if (answer !== 'y' && answer !== 'yes') {
      logger.info('Nothing written')
      return 1
    }
  }
  const connection = parseConnection(
    env.GARAJE_INIT_CONNECTION
      ? parseJson(env.GARAJE_INIT_CONNECTION)
      : await askConnection({ prompter, say }),
  )
  if (needsRestart(connection)) return restart(connection)
  const { directory, gateway } = await connect(connection)
  const config = await setupWizard({ directory, gateway, prompter, say }, connection)
  store.save(config)
  logger.info(`Configuration written to ${store.path}`)
  logger.info('Next: garaje --status')
  return 0
}
