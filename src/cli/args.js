import { ConfigMissingError, SessionExpiredError } from '../application/errors.js';
import { ConfigError } from '../domain/config.js';

export class UsageError extends Error {
  name = 'UsageError';
}

export const HELP = `Usage: garaje [command] [options]

Commands (default: book the next target date, waiting for the booking window to open)
  --init                 Run the setup wizard and write the configuration
  --status               Show the free parking spaces for the date
  --watch                Watch for cancellations and book the first space that frees up
  --checkin              Check in to today's reservations
  --login                Check or renew the session
  --help                 Show this help

Options
  --date YYYY-MM-DD      Target date (book, --status, --watch)
  --now                  Do not wait for the booking window (book)
  --dry-run              Do everything except the booking request (book, --watch)
  --every SECONDS        Interval between rounds (--watch, default 60)
  --max-min MINUTES      How long to keep retrying (--checkin, default 90)
`;

const COMMANDS = new Map([
  ['--init', 'init'],
  ['--status', 'status'],
  ['--watch', 'watch'],
  ['--checkin', 'checkin'],
  ['--login', 'login'],
  ['--help', 'help'],
]);

/** @param {string} flag @param {string} value  undefined (a missing value) fails the pattern as the text "undefined" */
function positiveInt(flag, value) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new UsageError(`${flag} needs a positive integer`);
  }
  return Number(value);
}

/** @param {string} value */
function realDate(value) {
  const ms = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) {
    throw new UsageError('--date needs a real date as YYYY-MM-DD');
  }
  return value;
}

/**
 * @param {string[]} argv
 * @returns {{command:'book'|'status'|'watch'|'checkin'|'login'|'init'|'help', date:string|null, now:boolean, dryRun:boolean, everySeconds:number, maxMinutes:number}}
 */
export function parseArgs(argv) {
  /** @type {string[]} */
  const commands = [];
  const result = { date: /** @type {string|null} */ (null), now: false, dryRun: false, everySeconds: 60, maxMinutes: 90 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const command = COMMANDS.get(arg);
    if (command !== undefined) commands.push(command);
    else if (arg === '--now') result.now = true;
    else if (arg === '--dry-run') result.dryRun = true;
    else if (arg === '--date') result.date = realDate(argv[++i]);
    else if (arg === '--every') result.everySeconds = positiveInt(arg, argv[++i]);
    else if (arg === '--max-min') result.maxMinutes = positiveInt(arg, argv[++i]);
    else throw new UsageError(`Unknown option: ${arg}`);
  }
  if (commands.length > 1) throw new UsageError('Only one command can be given at a time');
  const command = /** @type {'book'|'status'|'watch'|'checkin'|'login'|'init'|'help'} */ (commands[0] ?? 'book');
  return { command, ...result };
}

/** @param {unknown} error */
export function exitCodeFor(error) {
  if (error instanceof UsageError) return 64;
  if (error instanceof ConfigMissingError || error instanceof ConfigError || error instanceof SessionExpiredError) return 2;
  return 1;
}
