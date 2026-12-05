import { readFileSync } from 'node:fs'
import { describe, expect, it, test } from 'vitest'
import { ConfigError, DEFAULTS, parseConfig, parseConnection } from '../../src/domain/config.js'

const SPKI = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn+/9='

const minimal = () => ({
  baseUrl: 'https://acme.iofficeconnect.com',
  timeZone: 'Europe/Madrid',
  weekdays: [1, 3],
  start: '08:45',
  end: '16:00',
  parking: { centerId: 20, roomTypeId: 30, floorIds: [42, 43, 41], leadMinutes: 8640 },
})

/** @param {unknown} raw */
function problemsOf(raw) {
  try {
    parseConfig(raw)
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError)
    expect(/** @type {ConfigError} */ (e).name).toBe('ConfigError')
    return /** @type {ConfigError} */ (e).problems
  }
  throw new Error('expected ConfigError')
}

/** @param {Record<string, unknown>} extra */
const withParking = (extra) => ({ ...minimal(), parking: { ...minimal().parking, ...extra } })

test('a minimal config gets every default', () => {
  expect(parseConfig(minimal())).toEqual({
    baseUrl: 'https://acme.iofficeconnect.com',
    login: { mode: 'manual', email: null },
    tls: { extraCaFile: null, spkiAllowlist: [] },
    timeZone: 'Europe/Madrid',
    weekdays: [1, 3],
    start: '08:45',
    end: '16:00',
    parking: {
      centerId: 20,
      roomTypeId: 30,
      floorIds: [42, 43, 41],
      leadMinutes: 8640,
      sizeLabels: [],
      skipIfDescription: true,
      minLengthM: null,
      minWidthM: null,
    },
    desk: null,
    notify: 'auto',
    retryWindowSeconds: 90,
  })
})

test('a full config keeps its values and drops the trailing slash', () => {
  const full = {
    ...minimal(),
    baseUrl: 'https://acme.iofficeconnect.com/',
    login: { mode: 'okta-push', email: 'sam@acme.test' },
    tls: { extraCaFile: '/etc/ca.pem', spkiAllowlist: [SPKI] },
    parking: {
      ...minimal().parking,
      sizeLabels: ['Large'],
      skipIfDescription: false,
      minLengthM: 5,
      minWidthM: 2.2,
    },
    desk: { roomId: 9, name: 'Desk 9' },
    notify: 'none',
    retryWindowSeconds: 30,
  }
  expect(parseConfig(full)).toEqual({ ...full, baseUrl: 'https://acme.iofficeconnect.com' })
})

test('parsing mutates neither the input nor DEFAULTS and returns fresh objects', () => {
  const raw = minimal()
  const before = JSON.stringify(raw)
  const defaultsBefore = JSON.stringify(DEFAULTS)
  const first = parseConfig(raw)
  first.tls.spkiAllowlist.push('x')
  first.parking.sizeLabels.push('x')
  first.weekdays.push(5)
  first.parking.floorIds.push(1)
  expect(JSON.stringify(raw)).toBe(before)
  expect(JSON.stringify(DEFAULTS)).toBe(defaultsBefore)
  const second = parseConfig(raw)
  expect(second.tls.spkiAllowlist).toEqual([])
  expect(second.weekdays).toEqual([1, 3])
})

test('several problems are reported together, one per line, each naming its field', () => {
  const raw = {
    ...minimal(),
    baseUrl: 'http://x',
    start: '16:00',
    end: '08:45',
    timeZone: 'Mars/Phobos',
    weekdays: [],
  }
  const problems = problemsOf(raw)
  expect(problems).toHaveLength(4)
  for (const field of ['baseUrl', 'start', 'timeZone', 'weekdays']) {
    expect(problems.filter((/** @type {string} */ p) => p.startsWith(`${field}:`))).toHaveLength(1)
  }
  expect(() => parseConfig(raw)).toThrow(`Invalid configuration:\n${problems.join('\n')}`)
})

describe('invalid values', () => {
  test.each([
    ['non-object', 'oops', 'config: must be a JSON object'],
    ['null', null, 'config: must be a JSON object'],
    ['array', [], 'config: must be a JSON object'],
    ['missing baseUrl', { ...minimal(), baseUrl: undefined }, 'baseUrl: must be an https URL'],
    ['unparsable baseUrl', { ...minimal(), baseUrl: 'not a url' }, 'baseUrl: must be an https URL'],
    [
      'array-like baseUrl',
      { ...minimal(), baseUrl: ['https://acme.iofficeconnect.com'] },
      'baseUrl: must be an https URL',
    ],
    ['tls not an object', { ...minimal(), tls: 'x' }, 'tls: must be an object'],
    [
      'okta-push without email',
      { ...minimal(), login: { mode: 'okta-push' } },
      'login.email: is required when mode is "okta-push"',
    ],
    [
      'okta-push with blank email',
      { ...minimal(), login: { mode: 'okta-push', email: '  ' } },
      'login.email: is required when mode is "okta-push"',
    ],
    [
      'unknown login mode',
      { ...minimal(), login: { mode: 'sso' } },
      'login.mode: must be "manual" or "okta-push"',
    ],
    [
      'non-string email',
      { ...minimal(), login: { mode: 'manual', email: 3 } },
      'login.email: must be a string or null',
    ],
    ['login not an object', { ...minimal(), login: 'manual' }, 'login: must be an object'],
    [
      'non-string extraCaFile',
      { ...minimal(), tls: { extraCaFile: 3 } },
      'tls.extraCaFile: must be a string or null',
    ],
    [
      'non-string spki entry',
      { ...minimal(), tls: { spkiAllowlist: [1] } },
      'tls.spkiAllowlist: must be an array of strings',
    ],
    [
      'spki entry too short',
      { ...minimal(), tls: { spkiAllowlist: ['abc='] } },
      'tls.spkiAllowlist: entries must be base64 SHA-256 SPKI hashes',
    ],
    [
      'spki entry without padding',
      { ...minimal(), tls: { spkiAllowlist: [SPKI.slice(0, 43)] } },
      'tls.spkiAllowlist: entries must be base64 SHA-256 SPKI hashes',
    ],
    [
      'spki entry with a bad character',
      { ...minimal(), tls: { spkiAllowlist: [`${SPKI.slice(0, 42)}-=`] } },
      'tls.spkiAllowlist: entries must be base64 SHA-256 SPKI hashes',
    ],
    [
      'spki entry with a prefix',
      { ...minimal(), tls: { spkiAllowlist: [`x${SPKI}`] } },
      'tls.spkiAllowlist: entries must be base64 SHA-256 SPKI hashes',
    ],
    [
      'spki entry with a suffix',
      { ...minimal(), tls: { spkiAllowlist: [`${SPKI}x`] } },
      'tls.spkiAllowlist: entries must be base64 SHA-256 SPKI hashes',
    ],
    [
      'spki not an array',
      { ...minimal(), tls: { spkiAllowlist: 'a' } },
      'tls.spkiAllowlist: must be an array of strings',
    ],
    [
      'missing timeZone',
      { ...minimal(), timeZone: undefined },
      'timeZone: must be a valid IANA time zone',
    ],
    [
      'weekday 7',
      { ...minimal(), weekdays: [7] },
      'weekdays: must be a non-empty array of integers 0-6 (0 = Sunday)',
    ],
    [
      'weekday -1',
      { ...minimal(), weekdays: [-1] },
      'weekdays: must be a non-empty array of integers 0-6 (0 = Sunday)',
    ],
    [
      'fractional weekday',
      { ...minimal(), weekdays: [1.5] },
      'weekdays: must be a non-empty array of integers 0-6 (0 = Sunday)',
    ],
    [
      'weekdays not an array',
      { ...minimal(), weekdays: 1 },
      'weekdays: must be a non-empty array of integers 0-6 (0 = Sunday)',
    ],
    [
      'credentials in baseUrl',
      { ...minimal(), baseUrl: 'https://u:p@acme.iofficeconnect.com' },
      'baseUrl: must be an https URL',
    ],
    [
      'username only in baseUrl',
      { ...minimal(), baseUrl: 'https://u@acme.iofficeconnect.com' },
      'baseUrl: must be an https URL',
    ],
    [
      'query in baseUrl',
      { ...minimal(), baseUrl: 'https://acme.iofficeconnect.com/?q=1' },
      'baseUrl: must be an https URL',
    ],
    [
      'fragment in baseUrl',
      { ...minimal(), baseUrl: 'https://acme.iofficeconnect.com/#f' },
      'baseUrl: must be an https URL',
    ],
    [
      'infinite minLengthM',
      withParking({ minLengthM: Infinity }),
      'parking.minLengthM: must be null or a positive number',
    ],
    ['non-string start', { ...minimal(), start: ['08:45'] }, 'start: must be HH:MM'],
    ['non-string end', { ...minimal(), end: ['16:00'] }, 'end: must be HH:MM'],
    ['trailing characters in end', { ...minimal(), end: '16:000' }, 'end: must be HH:MM'],
    ['leading characters in start', { ...minimal(), start: 'x08:45' }, 'start: must be HH:MM'],
    ['start 24:00', { ...minimal(), start: '24:00' }, 'start: must be HH:MM'],
    ['start minutes 60', { ...minimal(), start: '08:60' }, 'start: must be HH:MM'],
    ['start without padding', { ...minimal(), start: '8:45' }, 'start: must be HH:MM'],
    ['end not a string', { ...minimal(), end: 16 }, 'end: must be HH:MM'],
    ['end equal to start', { ...minimal(), end: '08:45' }, 'start: must be earlier than end'],
    [
      'parking id zero',
      withParking({ centerId: 0 }),
      'parking.centerId: must be a positive integer',
    ],
    [
      'parking id fractional',
      withParking({ roomTypeId: 1.5 }),
      'parking.roomTypeId: must be a positive integer',
    ],
    [
      'empty floorIds',
      withParking({ floorIds: [] }),
      'parking.floorIds: must be a non-empty array of positive integers',
    ],
    [
      'bad floor id',
      withParking({ floorIds: [1, 0] }),
      'parking.floorIds: must be a non-empty array of positive integers',
    ],
    [
      'floorIds not an array',
      withParking({ floorIds: 4 }),
      'parking.floorIds: must be a non-empty array of positive integers',
    ],
    [
      'leadMinutes zero',
      withParking({ leadMinutes: 0 }),
      'parking.leadMinutes: must be a positive integer',
    ],
    [
      'sizeLabels not strings',
      withParking({ sizeLabels: [1] }),
      'parking.sizeLabels: must be an array of strings',
    ],
    [
      'skipIfDescription not boolean',
      withParking({ skipIfDescription: 'yes' }),
      'parking.skipIfDescription: must be a boolean',
    ],
    [
      'minLengthM zero',
      withParking({ minLengthM: 0 }),
      'parking.minLengthM: must be null or a positive number',
    ],
    [
      'minWidthM string',
      withParking({ minWidthM: '2' }),
      'parking.minWidthM: must be null or a positive number',
    ],
    ['parking not an object', { ...minimal(), parking: 3 }, 'parking: must be an object'],
    [
      'missing parking',
      { ...minimal(), parking: undefined },
      'parking.centerId: must be a positive integer',
    ],
    [
      'desk with bad room id',
      { ...minimal(), desk: { roomId: 0, name: 'D' } },
      'desk: must be null or {roomId: positive integer, name: non-empty string}',
    ],
    [
      'desk with empty name',
      { ...minimal(), desk: { roomId: 1, name: '' } },
      'desk: must be null or {roomId: positive integer, name: non-empty string}',
    ],
    [
      'desk not an object',
      { ...minimal(), desk: 5 },
      'desk: must be null or {roomId: positive integer, name: non-empty string}',
    ],
    ['unknown notify', { ...minimal(), notify: 'email' }, 'notify: must be "auto" or "none"'],
    [
      'retry window zero',
      { ...minimal(), retryWindowSeconds: 0 },
      'retryWindowSeconds: must be a positive integer',
    ],
    [
      'retry window fractional',
      { ...minimal(), retryWindowSeconds: 1.5 },
      'retryWindowSeconds: must be a positive integer',
    ],
  ])('%s', (_name, raw, problem) => {
    expect(problemsOf(raw)).toContain(problem)
  })
})

test.each([
  ['invalid start with valid end', { start: '25:00' }, ['start: must be HH:MM']],
  ['valid start with invalid end', { end: '99:00' }, ['end: must be HH:MM']],
])('a bad time field is the only problem: %s', (_name, patch, expected) => {
  expect(problemsOf({ ...minimal(), ...patch })).toEqual(expected)
})

test('only invalid weekdays among valid ones are rejected', () => {
  expect(problemsOf({ ...minimal(), weekdays: [1, 9] })).toHaveLength(1)
})

test.each([
  ['several trailing slashes', 'https://acme.iofficeconnect.com//'],
  ['surrounding whitespace', '  https://acme.iofficeconnect.com/  '],
])('baseUrl is normalised: %s', (_name, baseUrl) => {
  expect(parseConfig({ ...minimal(), baseUrl }).baseUrl).toBe('https://acme.iofficeconnect.com')
})

test('baseUrl keeps a path prefix', () => {
  expect(parseConfig({ ...minimal(), baseUrl: 'https://acme.test/app/' }).baseUrl).toBe(
    'https://acme.test/app',
  )
})

test.each([
  ['start 00:00 and end 23:59', { start: '00:00', end: '23:59' }],
  ['weekdays 0 and 6', { weekdays: [0, 6] }],
  ['fractional minimum size', { parking: { ...minimal().parking, minLengthM: 0.5 } }],
])('accepts boundary values: %s', (_name, patch) => {
  expect(() => parseConfig({ ...minimal(), ...patch })).not.toThrow()
})

describe('parseConnection', () => {
  const ok = { baseUrl: 'https://acme.iofficeconnect.com' }

  it('applies the defaults and normalises the address', () => {
    expect(parseConnection({ baseUrl: 'https://acme.iofficeconnect.com//' })).toEqual({
      baseUrl: 'https://acme.iofficeconnect.com',
      login: { mode: 'manual', email: null },
      tls: { extraCaFile: null, spkiAllowlist: [] },
    })
  })

  it('keeps what was given and copies the hash list', () => {
    const spkiAllowlist = [SPKI]
    const parsed = parseConnection({
      ...ok,
      login: { mode: 'okta-push', email: 'sam@acme.com' },
      tls: { extraCaFile: '/ca.pem', spkiAllowlist },
    })
    expect(parsed).toEqual({
      baseUrl: ok.baseUrl,
      login: { mode: 'okta-push', email: 'sam@acme.com' },
      tls: { extraCaFile: '/ca.pem', spkiAllowlist: [SPKI] },
    })
    expect(parsed.tls.spkiAllowlist).not.toBe(spkiAllowlist)
  })

  it.each([
    [null, ['connection: must be a JSON object']],
    [[], ['connection: must be a JSON object']],
    [{}, ['baseUrl: must be an https URL']],
    [{ baseUrl: 'http://acme.example.com' }, ['baseUrl: must be an https URL']],
    [{ baseUrl: 'https://u:p@acme.example.com' }, ['baseUrl: must be an https URL']],
    [{ baseUrl: 'https://acme.example.com/?a=1' }, ['baseUrl: must be an https URL']],
    [{ ...ok, login: 'x' }, ['login: must be an object']],
    [{ ...ok, login: { mode: 'sso' } }, ['login.mode: must be "manual" or "okta-push"']],
    [
      { ...ok, login: { mode: 'okta-push' } },
      ['login.email: is required when mode is "okta-push"'],
    ],
    [{ ...ok, tls: { extraCaFile: 3 } }, ['tls.extraCaFile: must be a string or null']],
    [{ ...ok, tls: { spkiAllowlist: 'x' } }, ['tls.spkiAllowlist: must be an array of strings']],
    [{ ...ok, tls: { spkiAllowlist: 5 } }, ['tls.spkiAllowlist: must be an array of strings']],
    [
      { ...ok, tls: { spkiAllowlist: ['short'] } },
      ['tls.spkiAllowlist: entries must be base64 SHA-256 SPKI hashes'],
    ],
    [
      { baseUrl: 'ftp://x', login: { mode: 'sso' }, tls: 1 },
      [
        'baseUrl: must be an https URL',
        'login.mode: must be "manual" or "okta-push"',
        'tls: must be an object',
      ],
    ],
  ])('rejects %j', (/** @type {unknown} */ raw, /** @type {string[]} */ problems) => {
    let caught
    try {
      parseConnection(raw)
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(ConfigError)
    expect(/** @type {ConfigError} */ (caught).problems).toEqual(problems)
  })
})

it('ships an example configuration that is valid as written', () => {
  const example = JSON.parse(
    readFileSync(new URL('../../config.example.json', import.meta.url), 'utf8'),
  )
  expect(parseConfig(example)).toEqual(example)
})
