import { ConfigMissingError, InputEndedError, SessionExpiredError } from '../application/errors.js'
import { ConfigError } from '../domain/config.js'

export class UsageError extends Error {
  name = 'UsageError'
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
`

const COMMANDS = new Map([
  ['--init', 'init'],
  ['--status', 'status'],
  ['--watch', 'watch'],
  ['--checkin', 'checkin'],
  ['--login', 'login'],
  ['--help', 'help'],
])

/** @type {Record<string, string[]>} */
const APPLIES_TO = {
  '--now': ['book'],
  '--dry-run': ['book', 'watch'],
  '--date': ['book', 'status', 'watch'],
  '--every': ['watch'],
  '--max-min': ['checkin'],
}

/** @param {string} flag @param {string} value  undefined (a missing value) fails the pattern as the text "undefined" */
function positiveInt(flag, value) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new UsageError(`${flag} needs a positive integer`)
  }
  return Number(value)
}

/** @param {string} value */
function realDate(value) {
  const ms = Date.parse(`${value}T00:00:00Z`)
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) {
    throw new UsageError('--date needs a real date as YYYY-MM-DD')
  }
  return value
}

/**
 * @param {string[]} argv
 * @returns {{command:'book'|'status'|'watch'|'checkin'|'login'|'init'|'help', date:string|null, now:boolean, dryRun:boolean, everySeconds:number, maxMinutes:number}}
 */
export function parseArgs(argv) {
  /** @type {string[]} */
  const commands = []
  /** @type {string[]} */
  const given = []
  const result = {
    date: /** @type {string|null} */ (null),
    now: false,
    dryRun: false,
    everySeconds: 60,
    maxMinutes: 90,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const command = COMMANDS.get(arg)
    if (command !== undefined) {
      commands.push(command)
      continue
    }
    if (!Object.hasOwn(APPLIES_TO, arg)) throw new UsageError(`Unknown option: ${arg}`)
    if (given.includes(arg)) throw new UsageError(`${arg} was given more than once`)
    given.push(arg)
    if (arg === '--now') result.now = true
    else if (arg === '--dry-run') result.dryRun = true
    else if (arg === '--date') result.date = realDate(argv[++i])
    else if (arg === '--every') result.everySeconds = positiveInt(arg, argv[++i])
    else result.maxMinutes = positiveInt(arg, argv[++i])
  }
  if (commands.length > 1) throw new UsageError('Only one command can be given at a time')
  const command = /** @type {'book'|'status'|'watch'|'checkin'|'login'|'init'|'help'} */ (
    commands[0] ?? 'book'
  )
  for (const option of given) {
    if (!APPLIES_TO[option].includes(command)) {
      throw new UsageError(
        `${option} cannot be used with ${command === 'book' ? 'the default booking command' : `--${command}`}`,
      )
    }
  }
  return { command, ...result }
}

/**
 * The one place that turns a failure into an exit code and a message for stderr.
 * @param {unknown} error
 * @param {string} [command] the parsed command; a watch announces its own failures
 * @returns {{code:number, message:string, announce:boolean}} `announce`: nobody is at a terminal to read it, so log it and send a notification
 */
export function failureFor(error, command) {
  if (error instanceof UsageError)
    return { code: 64, message: `${error.message}\n\n${HELP}`, announce: false }
  if (error instanceof ConfigMissingError)
    return {
      code: 2,
      message: 'No configuration found. Run `garaje --init` first.',
      announce: false,
    }
  if (error instanceof ConfigError) return { code: 2, message: error.message, announce: false }
  if (error instanceof SessionExpiredError)
    return {
      code: 2,
      message: 'Session expired or sign-in not completed. Run `garaje --login`.',
      announce: command !== 'watch',
    }
  if (error instanceof InputEndedError)
    return { code: 1, message: `Setup cancelled: ${error.message}`, announce: false }
  const text = error instanceof Error ? error.message : String(error)
  return { code: 1, message: `Error: ${text.split('\n')[0]}`, announce: command !== 'watch' }
}
