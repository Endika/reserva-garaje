import { spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFileConfigStore } from '../infrastructure/fileConfigStore.js';
import { createFileLogger } from '../infrastructure/fileLogger.js';
import { createIofficeGateway } from '../infrastructure/iofficeGateway.js';
import { createNotifier, detectEnvironment, notifierKind, runCommandLine } from '../infrastructure/notifiers.js';
import { createPlaywrightSession } from '../infrastructure/playwrightSession.js';
import { systemClock } from '../infrastructure/systemClock.js';
import { failureFor, HELP, parseArgs } from './args.js';
import { runCommand } from './run.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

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
      process.stderr.write('--init is not implemented yet\n');
      return 64;
    }
    const store = createFileConfigStore(env.GARAJE_CONFIG || join(ROOT, 'config.json'));
    const config = store.load();
    if (config.tls.extraCaFile && !env.NODE_EXTRA_CA_CERTS) {
      // Node reads NODE_EXTRA_CA_CERTS only at start-up.
      const child = spawnSync(process.execPath, [String(options.entry), ...argv], {
        stdio: 'inherit',
        env: { ...env, NODE_EXTRA_CA_CERTS: config.tls.extraCaFile },
      });
      if (child.error) {
        process.stderr.write('Error: could not restart with the extra CA file\n');
        return 1;
      }
      if (child.signal) return 128 + (constants.signals[child.signal] ?? 0);
      return child.status ?? 1;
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
