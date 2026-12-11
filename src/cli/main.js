import { spawnSync } from 'node:child_process'
import { constants } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createFileConfigStore } from '../infrastructure/fileConfigStore.js'
import { createFileLogger } from '../infrastructure/fileLogger.js'
import { createIofficeGateway } from '../infrastructure/iofficeGateway.js'
import {
  createNotifier,
  detectEnvironment,
  notifierKind,
  runCommandLine,
} from '../infrastructure/notifiers.js'
import { createPlaywrightSession } from '../infrastructure/playwrightSession.js'
import { createReadlinePrompter } from '../infrastructure/readlinePrompter.js'
import { systemClock } from '../infrastructure/systemClock.js'
import { failureFor, HELP, parseArgs } from './args.js'
import { OVERWRITE_CONFIRMED, runInit } from './init.js'
import { runCommand } from './run.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

/**
 * Node reads NODE_EXTRA_CA_CERTS only at start-up, so the command runs again in a child process.
 * @param {string[]} argv
 * @param {Record<string,string|undefined>} childEnv
 * @param {{entry?:string}} options
 * @returns {number}
 */
function restart(argv, childEnv, options) {
  const child = spawnSync(process.execPath, [String(options.entry), ...argv], {
    stdio: 'inherit',
    env: childEnv,
  })
  if (child.error) {
    process.stderr.write('Error: could not restart with the extra CA file\n')
    return 1
  }
  if (child.signal) return 128 + (constants.signals[child.signal] ?? 0)
  return child.status ?? 1
}

/**
 * @param {Record<string,string|undefined>} env
 * @param {{baseUrl:string, login:import('../domain/types.js').LoginConfig, tls:import('../domain/types.js').TlsConfig, notify:'auto'|'none'}} connection
 * @param {import('../application/ports.js').Logger} [logger]
 */
function buildPorts(
  env,
  { baseUrl, login, tls, notify },
  logger = createFileLogger(join(ROOT, 'logs'), systemClock),
) {
  const clock = systemClock
  const notifier = createNotifier(notifierKind(detectEnvironment(env, notify)), {
    run: runCommandLine,
  })
  const session = createPlaywrightSession({
    baseUrl,
    login,
    tls,
    stateFile: join(ROOT, '.session.json'),
    logger,
    notifier,
  })
  const gateway = createIofficeGateway({
    baseUrl,
    session,
    clock,
    logger,
    reLogin: login.mode === 'okta-push',
    // A run with nobody at the screen must not send sign-in requests to the phone.
    allowLogin: env.GARAJE_UNATTENDED !== '1',
  })
  return { clock, logger, notifier, session, gateway }
}

/**
 * @param {string[]} argv
 * @param {Record<string,string|undefined>} env
 * @param {{entry?:string}} options
 * @returns {Promise<number>}
 */
async function init(argv, env, options) {
  const logger = createFileLogger(join(ROOT, 'logs'), systemClock)
  const prompter = createReadlinePrompter()
  try {
    return await runInit(
      {
        store: createFileConfigStore(env.GARAJE_CONFIG || join(ROOT, 'config.json')),
        prompter,
        say: (text) => void process.stdout.write(`${text}\n`),
        logger,
        connect: async (connection) => {
          const { gateway } = buildPorts(env, { ...connection, notify: 'auto' }, logger)
          return { directory: gateway, gateway }
        },
        needsRestart: (connection) =>
          Boolean(connection.tls.extraCaFile) && !env.NODE_EXTRA_CA_CERTS,
        restart: (connection) => {
          prompter.close()
          // The answers hold no secret, so the child can take them from its environment.
          return restart(
            argv,
            {
              ...env,
              NODE_EXTRA_CA_CERTS: String(connection.tls.extraCaFile),
              GARAJE_INIT_CONNECTION: JSON.stringify(connection),
              [OVERWRITE_CONFIRMED]: '1',
            },
            options,
          )
        },
      },
      env,
    )
  } finally {
    prompter.close()
  }
}

/**
 * @param {string[]} argv
 * @param {Record<string,string|undefined>} env
 * @param {{entry?:string}} [options]
 * @returns {Promise<number>}
 */
export async function main(argv, env, options = {}) {
  /** @type {ReturnType<typeof buildPorts>|null} */
  let ports = null
  /** @type {string|undefined} */
  let command
  try {
    const args = parseArgs(argv)
    command = args.command
    if (args.command === 'help') {
      process.stdout.write(HELP)
      return 0
    }
    if (args.command === 'init') {
      return await init(argv, env, options)
    }
    const store = createFileConfigStore(env.GARAJE_CONFIG || join(ROOT, 'config.json'))
    const config = store.load()
    if (config.tls.extraCaFile && !env.NODE_EXTRA_CA_CERTS) {
      return restart(argv, { ...env, NODE_EXTRA_CA_CERTS: config.tls.extraCaFile }, options)
    }
    ports = buildPorts(env, config)
    return await runCommand(ports, config, args)
  } catch (error) {
    const { code, message, announce } = failureFor(error, command)
    // The logger prints to the terminal too, so the message goes out once.
    if (ports) ports.logger.info(message)
    else process.stderr.write(`${message}\n`)
    if (announce && ports) {
      try {
        await ports.notifier.notify('garaje failed', message)
      } catch {
        // The message is already logged; a broken notifier must not change the exit code.
      }
    }
    return code
  }
}
