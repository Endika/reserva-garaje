import { describe, expect, it } from 'vitest'
import {
  ConfigMissingError,
  InputEndedError,
  NetworkError,
  SessionExpiredError,
} from '../../src/application/errors.js'
import { ConfigError } from '../../src/domain/config.js'
import { failureFor, HELP, parseArgs, UsageError } from '../../src/cli/args.js'

const defaults = {
  command: 'book',
  date: null,
  now: false,
  dryRun: false,
  everySeconds: 60,
  maxMinutes: 90,
}

describe('parseArgs', () => {
  it.each([
    [[], {}],
    [
      ['--date', '2026-12-09', '--now', '--dry-run'],
      { date: '2026-12-09', now: true, dryRun: true },
    ],
    [
      ['--watch', '--date', '2026-12-02', '--every', '30'],
      { command: 'watch', date: '2026-12-02', everySeconds: 30 },
    ],
    [['--checkin', '--max-min', '3'], { command: 'checkin', maxMinutes: 3 }],
    [['--status', '--date', '2026-12-09'], { command: 'status', date: '2026-12-09' }],
    [['--status'], { command: 'status' }],
    [['--watch', '--dry-run'], { command: 'watch', dryRun: true }],
    [['--login'], { command: 'login' }],
    [['--init'], { command: 'init' }],
    [['--help'], { command: 'help' }],
    [['--date', '2028-02-29'], { date: '2028-02-29' }],
  ])('parses %j', (argv, expected) => {
    expect(parseArgs(argv)).toEqual({ ...defaults, ...expected })
  })

  it.each([
    [['--fecha', '2026-12-09'], 'Unknown option: --fecha'],
    [['extra'], 'Unknown option: extra'],
    [['--status', '--watch'], 'Only one command can be given at a time'],
    [['--status', '--status'], 'Only one command can be given at a time'],
    [['--date'], '--date needs a real date as YYYY-MM-DD'],
    [['--date', '2026-13-40'], '--date needs a real date as YYYY-MM-DD'],
    [['--date', '2027-02-29'], '--date needs a real date as YYYY-MM-DD'],
    [['--date', '2026-02-30'], '--date needs a real date as YYYY-MM-DD'],
    [['--date', '2026-1-5'], '--date needs a real date as YYYY-MM-DD'],
    [['--date', '2026-12-09x'], '--date needs a real date as YYYY-MM-DD'],
    [['--date', 'x2026-12-09'], '--date needs a real date as YYYY-MM-DD'],
    [['--date', '2026-12'], '--date needs a real date as YYYY-MM-DD'],
    [['--now', '--now'], '--now was given more than once'],
    [['--date', '2026-12-09', '--date', '2026-12-10'], '--date was given more than once'],
    [['--every', '5', '--watch', '--every', '6'], '--every was given more than once'],
    [['--max-min', '5', '--checkin', '--max-min', '6'], '--max-min was given more than once'],
    [['--dry-run', '--dry-run'], '--dry-run was given more than once'],
    [['--now', '--status'], '--now cannot be used with --status'],
    [['--now', '--watch'], '--now cannot be used with --watch'],
    [['--dry-run', '--status'], '--dry-run cannot be used with --status'],
    [['--dry-run', '--checkin'], '--dry-run cannot be used with --checkin'],
    [['--date', '2026-12-09', '--checkin'], '--date cannot be used with --checkin'],
    [['--date', '2026-12-09', '--login'], '--date cannot be used with --login'],
    [['--every', '5'], '--every cannot be used with the default booking command'],
    [['--every', '5', '--status'], '--every cannot be used with --status'],
    [['--max-min', '5', '--watch'], '--max-min cannot be used with --watch'],
    [['--max-min', '5'], '--max-min cannot be used with the default booking command'],
    [['--now', '--init'], '--now cannot be used with --init'],
    [['--toString'], 'Unknown option: --toString'],
    [['--every'], '--every needs a positive integer'],
    [['--every', '0'], '--every needs a positive integer'],
    [['--every', '-3'], '--every needs a positive integer'],
    [['--every', '1.5'], '--every needs a positive integer'],
    [['--every', '05'], '--every needs a positive integer'],
    [['--every', '5 '], '--every needs a positive integer'],
    [['--every', '5x'], '--every needs a positive integer'],
    [['--every', '99999999999999999999'], '--every needs a positive integer'],
    [['--max-min'], '--max-min needs a positive integer'],
    [['--max-min', '0'], '--max-min needs a positive integer'],
    [['--max-min', 'abc'], '--max-min needs a positive integer'],
  ])('rejects %j', (argv, message) => {
    const attempt = () => parseArgs(argv)
    expect(attempt).toThrow(UsageError)
    expect(attempt).toThrow(new RegExp(`^${message}$`))
    try {
      attempt()
    } catch (error) {
      expect(/** @type {Error} */ (error).name).toBe('UsageError')
    }
  })

  it('documents every flag in the help', () => {
    for (const flag of [
      '--init',
      '--status',
      '--watch',
      '--checkin',
      '--login',
      '--help',
      '--date',
      '--now',
      '--dry-run',
      '--every',
      '--max-min',
    ]) {
      expect(HELP).toContain(flag)
    }
  })
})

describe('failureFor', () => {
  it.each([
    [new UsageError('bad flag'), 64, `bad flag\n\n${HELP}`, false],
    [new ConfigMissingError('x'), 2, 'No configuration found. Run `garaje --init` first.', false],
    [new ConfigError(['a: bad', 'b: bad']), 2, 'Invalid configuration:\na: bad\nb: bad', false],
    [
      new SessionExpiredError('GET /x: session rejected (HTTP 401)'),
      2,
      'Session expired or sign-in not completed. Run `garaje --login`.',
      true,
    ],
    [
      new NetworkError('GET /x: network failure (ECONNRESET)'),
      1,
      'Error: GET /x: network failure (ECONNRESET)',
      true,
    ],
    [new InputEndedError(), 1, 'Setup cancelled: no more input', false],
    [new Error('first line\n    at stack frame'), 1, 'Error: first line', true],
    ['text', 1, 'Error: text', true],
  ])('maps %s to code %i', (error, code, message, announce) => {
    expect(failureFor(error)).toEqual({ code, message, announce })
    expect(failureFor(error, 'book')).toEqual({ code, message, announce })
  })

  it.each([[new SessionExpiredError('x')], [new NetworkError('x')], [new Error('x')]])(
    'leaves the announcement of a failed watch (%s) to the watch itself',
    (error) => {
      expect(failureFor(error, 'watch').announce).toBe(false)
      expect(failureFor(error, 'status').announce).toBe(true)
    },
  )
})
