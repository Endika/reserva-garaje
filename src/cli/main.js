import { spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFileConfigStore } from '../infrastructure/fileConfigStore.js';
import { createFileLogger } from '../infrastructure/fileLogger.js';
import { createIofficeGateway } from '../infrastructure/iofficeGateway.js';
import { createNotifier, detectEnvironment, notifierKind, runCommandLine } from '../infrastructure/notifiers.js';
import { createPlaywrightSession } from '../infrastructure/playwrightSession.js';
import { createReadlinePrompter } from '../infrastructure/readlinePrompter.js';
import { systemClock } from '../infrastructure/systemClock.js';
import { failureFor, HELP, parseArgs } from './args.js';
import { OVERWRITE_CONFIRMED, runInit } from './init.js';
import { runCommand } from './run.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Node reads NODE_EXTRA_CA_CERTS only at start-up, so the command runs again in a child process.
 * @param {string[]} argv
 * @param {Record<string,string|undefined>} childEnv
 * @param {{entry?:string}} options
 * @returns {number}
 */
function restart(argv, childEnv, options) {
  const child = spawnSync(process.execPath, [String(options.entry), ...argv], { stdio: 'inherit', env: childEnv });
  if (child.error) {
    process.stderr.write('Error: could not restart with the extra CA file\n');
    return 1;
  }
  if (child.signal) return 128 + (constants.signals[child.signal] ?? 0);
  return child.status ?? 1;
}

/**
 * @param {string[]} argv
 * @param {Record<string,string|undefined>} env
 * @param {{entry?:string}} options
 * @returns {Promise<number>}
 */
async function init(argv, env, options) {
  const clock = systemClock;
  const logger = createFileLogger(join(ROOT, 'logs'), clock);
  const prompter = createReadlinePrompter();
  try {
    return await runInit({
      store: createFileConfigStore(env.GARAJE_CONFIG || join(ROOT, 'config.json')),
      prompter,
      say: (text) => void process.stdout.write(`${text}\n`),
      logger,
      connect: async (connection) => {
        const session = createPlaywrightSession({
          baseUrl: connection.baseUrl,
          login: connection.login,
          tls: connection.tls,
          stateFile: join(ROOT, '.session.json'),
          logger,
          notifier: createNotifier(notifierKind(detectEnvironment(env, 'auto')), { run: runCommandLine }),
        });
        const gateway = createIofficeGateway({
          baseUrl: connection.baseUrl,
          session,
          clock,
          logger,
          reLogin: connection.login.mode === 'okta-push',
        });
        return { directory: gateway, gateway };
      },
      needsRestart: (connection) => Boolean(connection.tls.extraCaFile) && !env.NODE_EXTRA_CA_CERTS,
      restart: (connection) => {
        prompter.close();
        // The answers hold no secret, so the child can take them from its environment.
        return restart(argv, {
          ...env,
          NODE_EXTRA_CA_CERTS: String(connection.tls.extraCaFile),
          GARAJE_INIT_CONNECTION: JSON.stringify(connection),
          [OVERWRITE_CONFIRMED]: '1',
        }, options);
      },
    }, env);
  } finally {
    prompter.close();
  }
}

/**
 * @param {string[]} argv
 * @param {Record<string,string|undefined>} env
 * @param {{entry?:string}} [options]
 * @returns {Promise<number>}
 */
export async function main(argv, env, options = {}) {
  try {
    const args = parseArgs(argv);
    if (args.command === 'help') {
      process.stdout.write(HELP);
      return 0;
    }
    if (args.command === 'init') {
      return await init(argv, env, options);
    }
    const store = createFileConfigStore(env.GARAJE_CONFIG || join(ROOT, 'config.json'));
    const config = store.load();
    if (config.tls.extraCaFile && !env.NODE_EXTRA_CA_CERTS) {
      return restart(argv, { ...env, NODE_EXTRA_CA_CERTS: config.tls.extraCaFile }, options);
    }
    const clock = systemClock;
    const logger = createFileLogger(join(ROOT, 'logs'), clock);
    const notifier = createNotifier(notifierKind(detectEnvironment(env, config.notify)), { run: runCommandLine });
    const session = createPlaywrightSession({
      baseUrl: config.baseUrl,
      login: config.login,
      tls: config.tls,
      stateFile: join(ROOT, '.session.json'),
      logger,
      notifier,
    });
    const gateway = createIofficeGateway({
      baseUrl: config.baseUrl,
      session,
      clock,
      logger,
      reLogin: config.login.mode === 'okta-push',
    });
    return await runCommand({ gateway, session, clock, logger, notifier }, config, args);
  } catch (error) {
    const { code, message } = failureFor(error);
    process.stderr.write(`${message}\n`);
    return code;
  }
}
