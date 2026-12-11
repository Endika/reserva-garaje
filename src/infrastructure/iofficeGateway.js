import { NetworkError, SessionExpiredError } from '../application/errors.js'
import { sizeLabelOf } from '../domain/candidates.js'
import { createDirectory, intId, isObject, isObjectArray, plain } from './iofficeDirectory.js'

const API = '/external/api/rest/v2'
const ATTEMPTS = 4
const TIMEOUT_MS = 15000
const rejectsToken = (/** @type {number} */ status) =>
  status === 401 || (status >= 300 && status < 400)

/**
 * @param {{
 *   baseUrl:string,
 *   session:import('../application/ports.js').SessionProvider,
 *   clock:import('../application/ports.js').Clock,
 *   logger:import('../application/ports.js').Logger,
 *   reLogin:boolean,
 *   allowLogin?:boolean,
 *   fetchImpl?:typeof fetch,
 * }} deps
 * `allowLogin: false` (nobody at the screen) never starts a sign-in: an expired session is a SessionExpiredError.
 * @returns {import('../application/ports.js').ReservationGateway & import('../application/ports.js').DirectoryGateway}
 */
export function createIofficeGateway({
  baseUrl,
  session,
  clock,
  logger,
  reLogin,
  allowLogin = true,
  fetchImpl = fetch,
}) {
  const root = baseUrl.replace(/\/+$/, '') + API
  /** @type {Promise<string>|null} */
  let pendingToken = null

  /** @param {boolean} allowLogin */
  const requestToken = (allowLogin) => {
    const pending = session.token({ allowLogin })
    pendingToken = pending
    // A failed request must not be cached: the next call asks the session again.
    pending.catch(() => {
      if (pendingToken === pending) pendingToken = null
    })
    return pending
  }

  const token = () => pendingToken ?? requestToken(allowLogin)

  /**
   * @param {string} method
   * @param {string} path
   * @param {Record<string,string|number|boolean>} query
   * @param {unknown} body
   * @param {string} accessToken
   */
  async function attempt(method, path, query, body, accessToken) {
    const url = `${root}${path}?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]))}`
    const hasBody = body !== undefined
    const payload = hasBody ? JSON.stringify(body) : undefined
    const maxAttempts = method === 'POST' ? 1 : ATTEMPTS
    /** @param {number} n @param {string} what */
    const backOff = async (n, what) => {
      if (n >= maxAttempts) throw new NetworkError(`${method} ${path}: ${what}`)
      logger.info(`${method} ${path}: ${what}, retry ${n}/${ATTEMPTS - 1}`)
      await clock.sleep(300 * n)
    }
    for (let n = 1; ; n++) {
      let res
      let text
      let t0
      let t1
      try {
        t0 = clock.now()
        res = await fetchImpl(url, {
          method,
          headers: {
            'x-access-token': accessToken,
            accept: 'application/json',
            ...(hasBody ? { 'content-type': 'application/json;charset=UTF-8' } : {}),
          },
          body: payload,
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        text = await res.text()
        t1 = clock.now()
      } catch (error) {
        const failure = /** @type {any} */ (error)
        const reason = failure.cause?.code ?? failure.name
        await backOff(n, `network failure (${reason})`)
        continue
      }
      /** @type {any} */
      let parsed = text
      try {
        parsed = JSON.parse(text)
      } catch {
        // keep the raw text
      }
      const refusal = [parsed?.errorDescription, parsed?.error].some(
        (v) => typeof v === 'string' && v !== '',
      )
      // A server error is transient; for a POST the outcome is unknown, which the caller handles as a network failure.
      // A write that comes back with an error text is a refusal like any other.
      if (res.status >= 500 && !(method !== 'GET' && refusal)) {
        await backOff(n, `HTTP ${res.status}`)
        continue
      }
      return { ok: res.ok, status: res.status, body: parsed, headers: res.headers, t0, t1 }
    }
  }

  /**
   * A redirect is treated like a rejected token: fetch never follows it, so the token cannot leave this origin.
   * @param {string} method
   * @param {string} path
   * @param {Record<string,string|number|boolean>} [query]
   * @param {unknown} [body]
   */
  async function send(method, path, query = {}, body = undefined) {
    let res = await attempt(method, path, query, body, await token())
    if (rejectsToken(res.status)) {
      res = await attempt(method, path, query, body, await requestToken(reLogin && allowLogin))
      if (rejectsToken(res.status)) {
        throw new SessionExpiredError(`${method} ${path}: session rejected (HTTP ${res.status})`)
      }
    }
    return res
  }

  /** @type {import('./iofficeDirectory.js').Read} */
  async function read(path, query, check) {
    const res = await send('GET', path, query)
    if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status}`)
    if (!check(res.body)) throw new Error(`GET ${path}: unexpected response`)
    return res
  }

  /** @param {{ok:boolean,status:number,body:any}} res @returns {import('../application/ports.js').ReserveResult} */
  const outcome = (res) =>
    res.ok
      ? { ok: true }
      : { ok: false, code: res.body?.errorDescription || res.body?.error || String(res.status) }

  /** Floor plans do not change while the process runs. @type {Map<number, import('../domain/types.js').RoomShape[]>} */
  const shapeCache = new Map()
  const meQuery = { selector: 'id,name' }
  const hasId = (/** @type {any} */ b) => isObject(b) && typeof b.id === 'number'

  return {
    ...createDirectory(read),

    async currentUser() {
      const { body } = await read('/users/me', meQuery, hasId)
      return { id: body.id, name: plain(body.name) }
    },

    async serverOffsetMs() {
      await token()
      const { headers, t0, t1 } = await read('/users/me', meQuery, hasId)
      const offset = Date.parse(String(headers.get('date'))) - (t0 + t1) / 2
      if (Number.isFinite(offset)) return offset
      logger.info('server clock offset unavailable, assuming 0')
      return 0
    },

    async rooms(floorIds) {
      const out = []
      for (const f of floorIds) {
        const { body } = await read(
          '/rooms',
          {
            floorId: f,
            includeReservable: true,
            includeNonReservable: false,
            limit: 1000,
            selector:
              'name,longDescription,description,type,anonymousReservations(startDate,endDate)',
          },
          isObjectArray,
        )
        for (const r of body) {
          out.push({
            id: r.id,
            name: plain(r.name),
            floorId: f,
            typeId: r.type?.id,
            sizeLabel: sizeLabelOf(r.longDescription),
            description: (r.description ?? '').replace(/<[^>]*>/g, '').trim(),
            busy: (r.anonymousReservations ?? []).map((/** @type {any} */ a) => ({
              start: a.startDate,
              end: a.endDate,
            })),
          })
        }
      }
      return out
    },

    async shapes(floorIds) {
      const out = []
      for (const f of floorIds) {
        let floor = shapeCache.get(f)
        if (floor === undefined) {
          const { body } = await read(
            `/floors/${intId(f)}`,
            { limit: 1000, selector: 'rooms(name,area,type,metaData(points(x,y)))' },
            (b) => isObject(b) && isObjectArray(b.rooms),
          )
          floor = []
          for (const r of body.rooms) {
            const points = r.metaData?.points
            if (typeof r.area === 'number' && Array.isArray(points)) {
              floor.push({
                roomId: r.id,
                area: r.area,
                points: points.map((/** @type {any} */ p) => ({ x: p.x, y: p.y })),
              })
            }
          }
          shapeCache.set(f, floor)
        }
        out.push(...floor)
      }
      return out
    },

    async reservations(userId, fromMs, toMs) {
      const { body } = await read(
        '/reservations',
        {
          userId,
          startDate: fromMs,
          endDate: toMs,
          selector: 'startDate,endDate,checkedIn,checkedOut,user(id),room(name,type)',
        },
        isObjectArray,
      )
      return body
        .filter((/** @type {any} */ r) => r.room?.type && (!r.user || r.user.id === userId))
        .map((/** @type {any} */ r) => ({
          id: r.id,
          start: r.startDate,
          end: r.endDate,
          checkedIn: Boolean(r.checkedIn),
          room: { id: r.room.id, name: plain(r.room.name), typeId: r.room.type.id },
        }))
    },

    async reserve({ userId, roomId, centerId, slot }) {
      const res = await send(
        'POST',
        '/reservations',
        { selector: 'startDate,endDate,room(name)' },
        {
          guests: [],
          notes: '',
          user: { id: userId },
          startDate: slot.start,
          endDate: slot.end,
          allDay: false,
          selectedEvent: { id: 'reservations.Part_Day_Event' },
          center: { id: centerId },
          room: { id: roomId },
          numberOfPeople: 1,
          createdFrom: 'web',
        },
      )
      return outcome(res)
    },

    async checkIn(reservationId) {
      return outcome(await send('PUT', `/reservations/${intId(reservationId)}/checkIn`))
    },
  }
}
