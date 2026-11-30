import { describe, expect, it } from 'vitest';
import { ConfigMissingError, NetworkError, SessionExpiredError } from '../src/application/errors.js';
import { ConfigError } from '../src/domain/config.js';
import { exitCodeFor, HELP, parseArgs, UsageError } from '../src/cli/args.js';

const defaults = { command: 'book', date: null, now: false, dryRun: false, everySeconds: 60, maxMinutes: 90 };

describe('parseArgs', () => {
  it.each([
    [[], {}],
    [['--date', '2026-12-09', '--now', '--dry-run'], { date: '2026-12-09', now: true, dryRun: true }],
    [['--watch', '--date', '2026-12-02', '--every', '30'], { command: 'watch', date: '2026-12-02', everySeconds: 30 }],
    [['--checkin', '--max-min', '3'], { command: 'checkin', maxMinutes: 3 }],
    [['--status'], { command: 'status' }],
    [['--login'], { command: 'login' }],
    [['--init'], { command: 'init' }],
    [['--help'], { command: 'help' }],
    [['--date', '2028-02-29'], { date: '2028-02-29' }],
  ])('parses %j', (argv, expected) => {
    expect(parseArgs(argv)).toEqual({ ...defaults, ...expected });
  });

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
    const attempt = () => parseArgs(argv);
    expect(attempt).toThrow(UsageError);
    expect(attempt).toThrow(new RegExp(`^${message}$`));
    try {
      attempt();
    } catch (error) {
      expect(/** @type {Error} */ (error).name).toBe('UsageError');
    }
  });

  it('documents every flag in the help', () => {
    for (const flag of ['--init', '--status', '--watch', '--checkin', '--login', '--help', '--date', '--now', '--dry-run', '--every', '--max-min']) {
      expect(HELP).toContain(flag);
    }
  });
});

describe('exitCodeFor', () => {
  it.each([
    [new UsageError('x'), 64],
    [new ConfigMissingError('x'), 2],
    [new ConfigError(['x']), 2],
    [new SessionExpiredError('x'), 2],
    [new NetworkError('x'), 1],
    [new Error('x'), 1],
    ['text', 1],
  ])('maps %s to %i', (error, code) => {
    expect(exitCodeFor(error)).toBe(code);
  });
});
