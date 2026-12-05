export const DEFAULTS = Object.freeze({
  login: Object.freeze({ mode: 'manual', email: null }),
  tls: Object.freeze({ extraCaFile: null, spkiAllowlist: Object.freeze([]) }),
  parking: Object.freeze({
    sizeLabels: Object.freeze([]),
    skipIfDescription: true,
    minLengthM: null,
    minWidthM: null,
  }),
  desk: null,
  notify: 'auto',
  retryWindowSeconds: 90,
})

export class ConfigError extends Error {
  /** @param {string[]} problems */
  constructor(problems) {
    super(`Invalid configuration:\n${problems.join('\n')}`)
    this.name = 'ConfigError'
    this.problems = problems
  }
}

export const SPKI_HASH = /^[A-Za-z0-9+/]{43}=$/
export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

/** @param {string} start 'HH:MM' @param {string} end 'HH:MM' */
export const startsBeforeEnd = (start, end) => start < end

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
/** @param {unknown} v @returns {v is number} */
const isPositiveInt = (v) => Number.isInteger(v) && /** @type {number} */ (v) > 0
/** @param {unknown} v @returns {v is string[]} */
const isStringArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string')
/** @param {unknown} v @returns {v is string} */
const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== ''

/** @param {string} timeZone */
export function isValidTimeZone(timeZone) {
  let valid = true
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone })
  } catch {
    valid = false
  }
  return valid
}

/**
 * @param {unknown} value
 * @returns {string|null} origin plus path without trailing slashes, or null when unacceptable
 */
export function parseBaseUrl(value) {
  if (typeof value !== 'string') return null
  // The URL parser also strips surrounding whitespace.
  if (!URL.canParse(value)) return null
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    return null
  return url.origin + url.pathname.replace(/\/+$/, '')
}

/**
 * @param {unknown} value
 * @param {string} path
 * @param {(path:string, message:string) => unknown} fail
 * @returns {Record<string, unknown>}
 */
function section(value, path, fail) {
  if (value === undefined) return {}
  if (isObject(value)) return value
  fail(path, 'must be an object')
  return {}
}

/**
 * @param {Record<string, unknown>} raw
 * @param {(path:string, message:string) => unknown} fail
 */
function readConnection(raw, fail) {
  const baseUrl = parseBaseUrl(raw.baseUrl)
  if (baseUrl === null) fail('baseUrl', 'must be an https URL')

  const loginRaw = section(raw.login, 'login', fail)
  const mode = loginRaw.mode ?? DEFAULTS.login.mode
  const email = loginRaw.email ?? DEFAULTS.login.email
  if (mode !== 'manual' && mode !== 'okta-push')
    fail('login.mode', 'must be "manual" or "okta-push"')
  else if (mode === 'okta-push' && !isNonEmptyString(email))
    fail('login.email', 'is required when mode is "okta-push"')
  else if (email !== null && typeof email !== 'string')
    fail('login.email', 'must be a string or null')

  const tlsRaw = section(raw.tls, 'tls', fail)
  const extraCaFile = tlsRaw.extraCaFile ?? DEFAULTS.tls.extraCaFile
  const spkiAllowlist = tlsRaw.spkiAllowlist ?? DEFAULTS.tls.spkiAllowlist
  if (extraCaFile !== null && typeof extraCaFile !== 'string')
    fail('tls.extraCaFile', 'must be a string or null')
  if (!isStringArray(spkiAllowlist)) fail('tls.spkiAllowlist', 'must be an array of strings')
  else if (!spkiAllowlist.every((hash) => SPKI_HASH.test(hash)))
    fail('tls.spkiAllowlist', 'entries must be base64 SHA-256 SPKI hashes')

  // Every field was validated above; the casts only inform the type checker.
  return {
    baseUrl: /** @type {string} */ (baseUrl),
    login: /** @type {import('./types.js').LoginConfig} */ ({ mode, email }),
    // Array.from tolerates a non-array, which has already been reported by then.
    tls: /** @type {import('./types.js').TlsConfig} */ ({
      extraCaFile,
      spkiAllowlist: Array.from(/** @type {string[]} */ (spkiAllowlist)),
    }),
  }
}

/**
 * @param {unknown} raw
 * @returns {{baseUrl:string, login:import('./types.js').LoginConfig, tls:import('./types.js').TlsConfig}}
 */
export function parseConnection(raw) {
  if (!isObject(raw)) throw new ConfigError(['connection: must be a JSON object'])
  /** @type {string[]} */
  const problems = []
  const connection = readConnection(raw, (path, message) => problems.push(`${path}: ${message}`))
  if (problems.length > 0) throw new ConfigError(problems)
  return connection
}

/**
 * @param {unknown} raw
 * @returns {import('./types.js').Config}
 */
export function parseConfig(raw) {
  if (!isObject(raw)) throw new ConfigError(['config: must be a JSON object'])
  /** @type {string[]} */
  const problems = []
  /** @param {string} path @param {string} message */
  const fail = (path, message) => problems.push(`${path}: ${message}`)

  const { baseUrl, login, tls } = readConnection(raw, fail)

  const timeZone = raw.timeZone
  if (typeof timeZone !== 'string' || !isValidTimeZone(timeZone))
    fail('timeZone', 'must be a valid IANA time zone')

  const weekdays = raw.weekdays
  if (
    !Array.isArray(weekdays) ||
    weekdays.length === 0 ||
    !weekdays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)
  ) {
    fail('weekdays', 'must be a non-empty array of integers 0-6 (0 = Sunday)')
  }

  const { start, end } = raw
  const startOk = typeof start === 'string' && HHMM.test(start)
  const endOk = typeof end === 'string' && HHMM.test(end)
  if (!startOk) fail('start', 'must be HH:MM')
  if (!endOk) fail('end', 'must be HH:MM')
  if (startOk && endOk && !startsBeforeEnd(start, end)) fail('start', 'must be earlier than end')

  const parking = section(raw.parking, 'parking', fail)
  if (!isPositiveInt(parking.centerId)) fail('parking.centerId', 'must be a positive integer')
  if (!isPositiveInt(parking.roomTypeId)) fail('parking.roomTypeId', 'must be a positive integer')
  if (
    !Array.isArray(parking.floorIds) ||
    parking.floorIds.length === 0 ||
    !parking.floorIds.every(isPositiveInt)
  ) {
    fail('parking.floorIds', 'must be a non-empty array of positive integers')
  }
  if (!isPositiveInt(parking.leadMinutes)) fail('parking.leadMinutes', 'must be a positive integer')
  const sizeLabels = parking.sizeLabels ?? DEFAULTS.parking.sizeLabels
  if (!isStringArray(sizeLabels)) fail('parking.sizeLabels', 'must be an array of strings')
  const skipIfDescription = parking.skipIfDescription ?? DEFAULTS.parking.skipIfDescription
  if (typeof skipIfDescription !== 'boolean') fail('parking.skipIfDescription', 'must be a boolean')
  const minLengthM = parking.minLengthM ?? DEFAULTS.parking.minLengthM
  const minWidthM = parking.minWidthM ?? DEFAULTS.parking.minWidthM
  for (const [name, value] of [
    ['minLengthM', minLengthM],
    ['minWidthM', minWidthM],
  ]) {
    if (value !== null && !(Number.isFinite(value) && /** @type {number} */ (value) > 0)) {
      fail(`parking.${name}`, 'must be null or a positive number')
    }
  }

  const desk = raw.desk ?? DEFAULTS.desk
  if (
    desk !== null &&
    !(isObject(desk) && isPositiveInt(desk.roomId) && isNonEmptyString(desk.name))
  ) {
    fail('desk', 'must be null or {roomId: positive integer, name: non-empty string}')
  }

  const notify = raw.notify ?? DEFAULTS.notify
  if (notify !== 'auto' && notify !== 'none') fail('notify', 'must be "auto" or "none"')

  const retryWindowSeconds = raw.retryWindowSeconds ?? DEFAULTS.retryWindowSeconds
  if (!isPositiveInt(retryWindowSeconds)) fail('retryWindowSeconds', 'must be a positive integer')

  if (problems.length > 0) throw new ConfigError(problems)

  // Every field was validated above; the casts only inform the type checker.
  return /** @type {import('./types.js').Config} */ (
    /** @type {unknown} */ ({
      baseUrl,
      login,
      tls,
      timeZone,
      weekdays: [.../** @type {number[]} */ (weekdays)],
      start,
      end,
      parking: {
        centerId: parking.centerId,
        roomTypeId: parking.roomTypeId,
        floorIds: [.../** @type {number[]} */ (parking.floorIds)],
        leadMinutes: parking.leadMinutes,
        sizeLabels: [.../** @type {string[]} */ (sizeLabels)],
        skipIfDescription,
        minLengthM,
        minWidthM,
      },
      desk:
        desk === null
          ? null
          : { roomId: /** @type {any} */ (desk).roomId, name: /** @type {any} */ (desk).name },
      notify,
      retryWindowSeconds,
    })
  )
}
