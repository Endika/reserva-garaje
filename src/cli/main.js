import { spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { askText } from '../application/prompts.js';
import { askConnection, setupWizard } from '../application/setupWizard.js';
import { createFileConfigStore } from '../infrastructure/fileConfigStore.js';
import { createFileLogger } from '../infrastructure/fileLogger.js';
import { createIofficeGateway } from '../infrastructure/iofficeGateway.js';
import { createNotifier, detectEnvironment, notifierKind, runCommandLine } from '../infrastructure/notifiers.js';
import { createPlaywrightSession } from '../infrastructure/playwrightSession.js';
import { createReadlinePrompter } from '../infrastructure/readlinePrompter.js';
import { systemClock } from '../infrastructure/systemClock.js';
import { failureFor, HELP, parseArgs } from './args.js';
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
  const store = createFileConfigStore(env.GARAJE_CONFIG || join(ROOT, 'config.json'));
  const clock = systemClock;
  const logger = createFileLogger(join(ROOT, 'logs'), clock);
  const prompter = createReadlinePrompter();
  try {
    const connection = env.GARAJE_INIT_CONNECTION
      ? JSON.parse(env.GARAJE_INIT_CONNECTION)
      : await askConnection({ prompter, logger });
    if (connection.tls.extraCaFile && !env.NODE_EXTRA_CA_CERTS) {
      prompter.close();
      // The answers hold no secret, so the child can take them from its environment.
      return restart(argv, {
        ...env,
        NODE_EXTRA_CA_CERTS: connection.tls.extraCaFile,
        GARAJE_INIT_CONNECTION: JSON.stringify(connection),
      }, options);
    }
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
    const config = await setupWizard({ directory: gateway, gateway, prompter, logger }, connection);
    if (store.exists()) {
      const answer = String(await askText({ prompter }, 'A configuration already exists. Overwrite it? (y/N)', {
        fallback: 'n',
        parse: (raw) => raw.toLowerCase(),
      }));
      if (answer !== 'y' && answer !== 'yes') {
        logger.info('Nothing written');
        return 1;
      }
    }
    store.save(config);
    logger.info(`Configuration written to ${store.path}`);
    logger.info('Next: garaje --status');
    return 0;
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
