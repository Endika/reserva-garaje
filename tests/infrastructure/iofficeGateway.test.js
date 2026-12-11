import { inspect } from 'node:util'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createIofficeGateway } from '../../src/infrastructure/iofficeGateway.js'
import { NetworkError, SessionExpiredError } from '../../src/application/errors.js'
import { createFakeClock, createMemoryLogger } from '../support/fakes.js'
import { startHttpServer } from '../support/httpServer.js'

const BASE = '/external/api/rest/v2'
/** @type {Awaited<ReturnType<typeof startHttpServer>>} */
let server
beforeAll(async () => {
  server = await startHttpServer()
})
afterAll(() => server.close())
beforeEach(() => server.reset())

function setup(
  /** @type {{reLogin?:boolean, allowLogin?:boolean, fetchImpl?:typeof fetch, tokenFails?:boolean, token?:string, baseUrl?:string, startMs?:number}} */ opts = {},
) {
  const clock = createFakeClock(opts.startMs ?? 1_000_000)
  const logger = createMemoryLogger()
  /** @type {boolean[]} */
  const allowLogin = []
  const session = {
    token: async (/** @type {{allowLogin:boolean}} */ o) => {
      allowLogin.push(o.allowLogin)
      if (opts.tokenFails) throw new SessionExpiredError('expired')
      return opts.token ?? `t${allowLogin.length}`
    },
  }
  const gateway = createIofficeGateway({
    baseUrl: opts.baseUrl ?? server.baseUrl,
    session,
    clock,
    logger,
    reLogin: opts.reLogin ?? true,
    ...(opts.allowLogin === undefined ? {} : { allowLogin: opts.allowLogin }),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  })
  return { gateway, clock, logger, allowLogin }
}

const ME = `GET ${BASE}/users/me`

describe('transport', () => {
  it('sends the token and accept headers, and a content type only with a body', async () => {
    const { gateway, allowLogin } = setup()
    server.script(ME, { status: 200, body: { id: 7, name: 'Sam Doe' } })
    server.script(`POST ${BASE}/reservations`, { status: 200, body: {} })
    expect(await gateway.currentUser()).toEqual({ id: 7, name: 'Sam Doe' })
    await gateway.reserve({ userId: 7, roomId: 1, centerId: 20, slot: { start: 1, end: 2 } })
    const [get, post] = server.requests
    expect(get.query.selector).toBe('id,name')
    expect(get.headers['x-access-token']).toBe('t1')
    expect(get.headers.accept).toBe('application/json')
    expect(get.headers['content-type']).toBeUndefined()
    expect(post.headers['content-type']).toBe('application/json;charset=UTF-8')
    expect(allowLogin).toEqual([true])
  })

  it('retries a GET and a PUT after transport failures with growing backoff', async () => {
    const { gateway, clock, logger } = setup()
    const t0 = clock.now()
    server.script(
      ME,
      { destroy: true },
      { destroy: true },
      { status: 200, body: { id: 7, name: 'Sam Doe' } },
    )
    expect(await gateway.currentUser()).toEqual({ id: 7, name: 'Sam Doe' })
    expect(server.requests).toHaveLength(3)
    expect(clock.now() - t0).toBe(300 + 600)
    expect(logger.lines).toEqual([
      expect.stringMatching(/^GET \/users\/me: network failure \(\w+\), retry 1\/3$/),
      expect.stringMatching(/^GET \/users\/me: network failure \(\w+\), retry 2\/3$/),
    ])

    server.reset()
    server.script(`PUT ${BASE}/reservations/5/checkIn`, { destroy: true }, { status: 200 })
    expect(await gateway.checkIn(5)).toEqual({ ok: true })
    expect(server.requests).toHaveLength(2)
  })

  it('gives up after four attempts with a NetworkError', async () => {
    const { gateway } = setup()
    server.script(ME, { destroy: true })
    await expect(gateway.currentUser()).rejects.toThrow(
      /^GET \/users\/me: network failure \(\w+\)$/,
    )
    expect(server.requests).toHaveLength(4)
  })

  it('never retries a POST', async () => {
    const { gateway } = setup()
    server.script(`POST ${BASE}/reservations`, { destroy: true })
    await expect(
      gateway.reserve({ userId: 7, roomId: 1, centerId: 20, slot: { start: 1, end: 2 } }),
    ).rejects.toBeInstanceOf(NetworkError)
    expect(server.requests).toHaveLength(1)
  })

  it('treats a 5xx like a transport failure on a GET and a PUT, with the same attempts and backoff', async () => {
    const { gateway, clock, logger } = setup()
    const t0 = clock.now()
    server.script(
      ME,
      { status: 503 },
      { status: 502 },
      { status: 200, body: { id: 7, name: 'Sam Doe' } },
    )
    expect(await gateway.currentUser()).toEqual({ id: 7, name: 'Sam Doe' })
    expect(server.requests).toHaveLength(3)
    expect(clock.now() - t0).toBe(300 + 600)
    expect(logger.lines).toEqual([
      'GET /users/me: HTTP 503, retry 1/3',
      'GET /users/me: HTTP 502, retry 2/3',
    ])

    server.reset()
    server.script(`PUT ${BASE}/reservations/5/checkIn`, { status: 500 })
    const failure = await gateway.checkIn(5).catch((error) => error)
    expect(failure).toBeInstanceOf(NetworkError)
    expect(failure.message).toBe('PUT /reservations/5/checkIn: HTTP 500')
    expect(server.requests).toHaveLength(4)
  })

  it('gives up on a persistent 5xx with a NetworkError naming the status', async () => {
    const { gateway } = setup()
    server.script(ME, { status: 502 })
    const failure = await gateway.currentUser().catch((error) => error)
    expect(failure).toBeInstanceOf(NetworkError)
    expect(failure.message).toBe('GET /users/me: HTTP 502')
    expect(server.requests).toHaveLength(4)
  })

  it.each([
    [
      'POST',
      '/reservations',
      (/** @type {any} */ gw) =>
        gw.reserve({ userId: 7, roomId: 1, centerId: 20, slot: { start: 1, end: 2 } }),
    ],
    ['PUT', '/reservations/5/checkIn', (/** @type {any} */ gw) => gw.checkIn(5)],
  ])('treats a 5xx with an error text on a %s as a refusal', async (method, path, call) => {
    const { gateway } = setup()
    server.script(`${method} ${BASE}${path}`, {
      status: 500,
      body: { errorDescription: 'reservations.error.Max_Lead_Time' },
    })
    expect(await call(gateway)).toEqual({ ok: false, code: 'reservations.error.Max_Lead_Time' })
    expect(server.requests).toHaveLength(1)
    server.reset()
    server.script(`${method} ${BASE}${path}`, { status: 503, body: { error: 'overloaded' } })
    expect(await call(gateway)).toEqual({ ok: false, code: 'overloaded' })
    expect(server.requests).toHaveLength(1)
  })

  it.each([[{ errorDescription: '' }], [{ error: 7 }], [{}]])(
    'does not take %j on a POST 5xx for a refusal',
    async (body) => {
      const { gateway } = setup()
      server.script(`POST ${BASE}/reservations`, { status: 500, body })
      await expect(
        gateway.reserve({ userId: 7, roomId: 1, centerId: 20, slot: { start: 1, end: 2 } }),
      ).rejects.toBeInstanceOf(NetworkError)
      expect(server.requests).toHaveLength(1)
    },
  )

  it('keeps retrying a GET whose 5xx carries an error text', async () => {
    const { gateway } = setup()
    server.script(ME, { status: 500, body: { error: 'x' } })
    await expect(gateway.currentUser()).rejects.toBeInstanceOf(NetworkError)
    expect(server.requests).toHaveLength(4)
  })

  it('reports a 5xx on a POST as an unknown outcome after a single attempt', async () => {
    const { gateway } = setup()
    server.script(`POST ${BASE}/reservations`, { status: 502, body: '<html>' })
    const failure = await gateway
      .reserve({ userId: 7, roomId: 1, centerId: 20, slot: { start: 1, end: 2 } })
      .catch((error) => error)
    expect(failure).toBeInstanceOf(NetworkError)
    expect(failure.message).toBe('POST /reservations: HTTP 502')
    expect(server.requests).toHaveLength(1)
  })

  it('fetches a new token after a 401 and repeats the request', async () => {
    const { gateway, allowLogin } = setup({ reLogin: false })
    server.script(ME, { status: 401 }, { status: 200, body: { id: 7, name: 'Sam Doe' } })
    expect(await gateway.currentUser()).toEqual({ id: 7, name: 'Sam Doe' })
    expect(server.requests.map((r) => r.headers['x-access-token'])).toEqual(['t1', 't2'])
    expect(allowLogin).toEqual([true, false])
  })

  it('allows a sign-in for the new token after a 401 with reLogin', async () => {
    const { gateway, allowLogin } = setup()
    server.script(ME, { status: 401 }, { status: 200, body: { id: 7, name: 'Sam Doe' } })
    expect(await gateway.currentUser()).toEqual({ id: 7, name: 'Sam Doe' })
    expect(allowLogin).toEqual([true, true])
  })

  it('never asks for a sign-in when sign-in is not allowed, even with reLogin', async () => {
    const { gateway, allowLogin } = setup({ allowLogin: false })
    server.script(ME, { status: 401 }, { status: 200, body: { id: 7, name: 'Sam Doe' } })
    expect(await gateway.currentUser()).toEqual({ id: 7, name: 'Sam Doe' })
    expect(allowLogin).toEqual([false, false])
  })

  it('throws SessionExpiredError on a second 401', async () => {
    const { gateway } = setup()
    server.script(ME, { status: 401 })
    await expect(gateway.currentUser()).rejects.toThrow(
      new SessionExpiredError('GET /users/me: session rejected (HTTP 401)'),
    )
    expect(server.requests).toHaveLength(2)
  })

  it('asks the session again after a token request failed', async () => {
    let calls = 0
    const gateway = createIofficeGateway({
      baseUrl: server.baseUrl,
      session: {
        token: async () => {
          if (++calls === 1) throw new SessionExpiredError('expired')
          return 'fresh'
        },
      },
      clock: createFakeClock(1_000_000),
      logger: createMemoryLogger(),
      reLogin: true,
    })
    server.script(ME, { status: 200, body: { id: 7, name: 'Sam Doe' } })
    await expect(gateway.currentUser()).rejects.toBeInstanceOf(SessionExpiredError)
    expect(await gateway.currentUser()).toEqual({ id: 7, name: 'Sam Doe' })
    expect(calls).toBe(2)
    expect(server.requests.map((r) => r.headers['x-access-token'])).toEqual(['fresh'])
  })

  it('keeps a newer cached token when an older token request fails late', async () => {
    let calls = 0
    /** @type {() => void} */
    let failSecond = () => {}
    const gateway = createIofficeGateway({
      baseUrl: server.baseUrl,
      session: {
        token: async () => {
          calls++
          if (calls === 1) return 'old'
          if (calls === 2)
            return new Promise(
              (_, reject) => void (failSecond = () => reject(new SessionExpiredError('expired'))),
            )
          failSecond()
          return 'new'
        },
      },
      clock: createFakeClock(1_000_000),
      logger: createMemoryLogger(),
      reLogin: true,
    })
    server.script(
      ME,
      { status: 401 },
      { status: 401 },
      { status: 200, body: { id: 7, name: 'Sam Doe' } },
    )
    const settled = await Promise.allSettled([gateway.currentUser(), gateway.currentUser()])
    expect(settled.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(await gateway.currentUser()).toEqual({ id: 7, name: 'Sam Doe' })
    expect(calls).toBe(3)
  })

  it('lets a SessionExpiredError from the session propagate', async () => {
    const { gateway } = setup({ tokenFails: true })
    await expect(gateway.currentUser()).rejects.toBeInstanceOf(SessionExpiredError)
  })

  it('computes the server offset from the date header and the request midpoint', async () => {
    const clock = createFakeClock(Date.parse('2026-01-01T00:00:00Z'))
    const fetchImpl = /** @type {typeof fetch} */ (
      (url, init) => {
        clock.advance(2000)
        return fetch(url, init)
      }
    )
    const gateway = createIofficeGateway({
      baseUrl: server.baseUrl,
      session: { token: async () => 'tok' },
      clock,
      logger: createMemoryLogger(),
      reLogin: true,
      fetchImpl,
    })
    server.script(ME, {
      status: 200,
      body: { id: 7 },
      headers: { date: 'Thu, 01 Jan 2026 00:00:11 GMT' },
    })
    expect(await gateway.serverOffsetMs()).toBe(10_000)
  })

  it('measures the offset around the successful attempt only', async () => {
    const base = Date.parse('2026-01-01T00:00:00Z')
    const { gateway } = setup({ startMs: base - 900 })
    server.script(
      ME,
      { destroy: true },
      { destroy: true },
      { status: 200, body: { id: 7 }, headers: { date: 'Thu, 01 Jan 2026 00:00:00 GMT' } },
    )
    expect(await gateway.serverOffsetMs()).toBe(0)
    expect(server.requests).toHaveLength(3)
  })

  it.each([
    ['missing', { noDate: true }],
    ['garbage', { headers: { date: 'not a date' } }],
  ])('assumes a zero offset and logs it when the date header is %s', async (_name, extra) => {
    const { gateway, logger } = setup()
    server.script(ME, { status: 200, body: { id: 7 }, ...extra })
    expect(await gateway.serverOffsetMs()).toBe(0)
    expect(logger.lines).toEqual(['server clock offset unavailable, assuming 0'])
  })

  it('passes a timeout signal and manual redirects, and retries timeouts then fails with the reason', async () => {
    /** @type {RequestInit[]} */
    const inits = []
    const fetchImpl = /** @type {typeof fetch} */ (
      async (_url, init) => {
        inits.push(/** @type {RequestInit} */ (init))
        throw new DOMException('timed out', 'TimeoutError')
      }
    )
    const { gateway } = setup({ fetchImpl })
    await expect(gateway.currentUser()).rejects.toThrow(
      'GET /users/me: network failure (TimeoutError)',
    )
    expect(inits).toHaveLength(4)
    expect(inits[0].redirect).toBe('manual')
    expect(inits[0].signal).toBeInstanceOf(AbortSignal)
  })

  it('lets a programming error propagate instead of retrying it as a network failure', async () => {
    const { gateway } = setup()
    const slot = /** @type {any} */ ({ start: 1n, end: 2 })
    await expect(
      gateway.reserve({ userId: 7, roomId: 1, centerId: 20, slot }),
    ).rejects.toBeInstanceOf(TypeError)
    expect(server.requests).toHaveLength(0)
  })

  it('logs in once when two first calls run concurrently', async () => {
    const { gateway, allowLogin } = setup()
    server.script(ME, { status: 200, body: { id: 7, name: 'Sam Doe' } })
    await Promise.all([gateway.currentUser(), gateway.currentUser()])
    expect(allowLogin).toEqual([true])
  })

  it('does not produce a double slash with a trailing slash in the base url', async () => {
    const { gateway } = setup({ baseUrl: `${server.baseUrl}//` })
    server.script(ME, { status: 200, body: { id: 7, name: 'Sam Doe' } })
    await gateway.currentUser()
    expect(server.requests[0].path).toBe(`${BASE}/users/me`)
  })

  it.each([[1.5], [Number.NaN], ['1/../x']])(
    'rejects the id %s before any request',
    async (bad) => {
      const { gateway } = setup()
      const id = /** @type {any} */ (bad)
      for (const call of [
        () => gateway.building(id),
        () => gateway.centerRules(id),
        () => gateway.checkIn(id),
        () => gateway.shapes([id]),
      ]) {
        await expect(call()).rejects.toThrow('invalid id')
      }
      expect(server.requests).toHaveLength(0)
    },
  )

  it('never exposes the token in errors or logs', async () => {
    const token = 'tok-SECRET-123' // gitleaks:allow
    const { gateway, logger } = setup({ token })
    server.script(ME, { destroy: true })
    server.script(`GET ${BASE}/buildings`, { status: 500, body: 'boom' })
    server.script(`GET ${BASE}/rooms/`, { status: 200, body: '<html>' })
    /** @type {unknown[]} */
    const errors = []
    for (const call of [
      () => gateway.currentUser(),
      () => gateway.buildings(),
      () => gateway.searchRooms('x'),
    ]) {
      errors.push(
        await call().then(
          () => null,
          (e) => e,
        ),
      )
    }
    expect(errors.map((e) => /** @type {Error} */ (e).message)).toEqual([
      expect.stringContaining('network failure'),
      'GET /buildings: HTTP 500',
      'GET /rooms/: unexpected response',
    ])
    expect(logger.lines.length).toBeGreaterThan(0)
    expect(
      [...errors.map((e) => inspect(e, { depth: 5 })), ...logger.lines].some((t) =>
        t.includes(token),
      ),
    ).toBe(false)
  })
})

describe('redirects and rejected sessions', () => {
  /** @type {Awaited<ReturnType<typeof startHttpServer>>} */
  let other
  beforeAll(async () => {
    other = await startHttpServer()
  })
  afterAll(() => other.close())
  beforeEach(() => other.reset())

  const redirect = { status: 302, headers: { location: '' } }

  it('never follows a redirect, so the token never reaches another origin', async () => {
    const { gateway } = setup()
    other.script(`GET ${BASE}/users/me`, { status: 200, body: { id: 7, name: 'Sam Doe' } })
    server.script(ME, { ...redirect, headers: { location: `${other.baseUrl}${BASE}/users/me` } })
    await expect(gateway.currentUser()).rejects.toThrow(
      new SessionExpiredError('GET /users/me: session rejected (HTTP 302)'),
    )
    expect(other.requests).toHaveLength(0)
  })

  it('treats a redirect like a rejected token and repeats once with a new one', async () => {
    const { gateway, allowLogin } = setup({ reLogin: false })
    server.script(ME, redirect, { status: 200, body: { id: 7, name: 'Sam Doe' } })
    expect(await gateway.currentUser()).toEqual({ id: 7, name: 'Sam Doe' })
    expect(server.requests.map((r) => r.headers['x-access-token'])).toEqual(['t1', 't2'])
    expect(allowLogin).toEqual([true, false])
  })

  it.each([[300], [399]])('treats HTTP %i as a redirect', async (status) => {
    const { gateway } = setup()
    server.script(ME, { status })
    await expect(gateway.currentUser()).rejects.toBeInstanceOf(SessionExpiredError)
  })

  it('does not treat a 400 as a redirect', async () => {
    const { gateway } = setup()
    server.script(ME, { status: 400 })
    await expect(gateway.currentUser()).rejects.toThrow('GET /users/me: HTTP 400')
  })

  it('never reports a redirected booking as made', async () => {
    const { gateway } = setup()
    server.script(`POST ${BASE}/reservations`, redirect)
    await expect(
      gateway.reserve({ userId: 7, roomId: 1, centerId: 20, slot: { start: 1, end: 2 } }),
    ).rejects.toBeInstanceOf(SessionExpiredError)
    expect(server.requests).toHaveLength(2)
  })
})

describe('reservation gateway', () => {
  it('maps rooms per floor in the given order', async () => {
    const { gateway } = setup()
    const room = (/** @type {number} */ id, /** @type {any} */ extra = {}) => ({
      id,
      name: `P${id}`,
      type: { id: 30, name: 'Parking' },
      ...extra,
    })
    server.script(
      `GET ${BASE}/rooms`,
      {
        status: 200,
        body: [
          room(1, {
            longDescription: '<p>&nbsp;</p><p>Large </p>',
            description: '<b>Near lift</b> ',
            anonymousReservations: [{ startDate: 10, endDate: 20 }],
          }),
        ],
      },
      { status: 200, body: [{ id: 2, name: 'P2' }] },
    )
    const rooms = await gateway.rooms([42, 41])
    expect(rooms).toEqual([
      {
        id: 1,
        name: 'P1',
        floorId: 42,
        typeId: 30,
        sizeLabel: 'Large',
        description: 'Near lift',
        busy: [{ start: 10, end: 20 }],
      },
      {
        id: 2,
        name: 'P2',
        floorId: 41,
        typeId: undefined,
        sizeLabel: '',
        description: '',
        busy: [],
      },
    ])
    expect(server.requests.map((r) => r.query.floorId)).toEqual(['42', '41'])
    expect(server.requests[0].query).toMatchObject({
      includeReservable: 'true',
      includeNonReservable: 'false',
      limit: '1000',
      selector: 'name,longDescription,description,type,anonymousReservations(startDate,endDate)',
    })
  })

  it('maps shapes and skips rooms without numeric area or points', async () => {
    const { gateway } = setup()
    server.script(`GET ${BASE}/floors/41`, {
      status: 200,
      body: {
        rooms: [
          {
            id: 1,
            area: 12.5,
            metaData: {
              points: [
                { x: 0, y: 0 },
                { x: 1, y: 2 },
              ],
            },
          },
          { id: 2, area: 9, metaData: {} },
          { id: 3, metaData: { points: [] } },
          { id: 4, area: 3 },
        ],
      },
    })
    expect(await gateway.shapes([41])).toEqual([
      {
        roomId: 1,
        area: 12.5,
        points: [
          { x: 0, y: 0 },
          { x: 1, y: 2 },
        ],
      },
    ])
    expect(server.requests[0].query).toEqual({
      limit: '1000',
      selector: 'rooms(name,area,type,metaData(points(x,y)))',
    })
  })

  it('downloads the shapes of a floor once for the life of the gateway', async () => {
    const { gateway } = setup()
    const body = { rooms: [{ id: 1, area: 12.5, metaData: { points: [{ x: 0, y: 0 }] } }] }
    server.script(`GET ${BASE}/floors/41`, { status: 200, body })
    server.script(`GET ${BASE}/floors/42`, {
      status: 200,
      body: { rooms: [{ id: 2, area: 3, metaData: { points: [] } }] },
    })
    const first = await gateway.shapes([41, 42])
    expect(await gateway.shapes([41, 42])).toEqual(first)
    expect(await gateway.shapes([41])).toEqual([
      { roomId: 1, area: 12.5, points: [{ x: 0, y: 0 }] },
    ])
    expect(server.requests.map((r) => r.path)).toEqual([`${BASE}/floors/41`, `${BASE}/floors/42`])
  })

  it('keeps only the own reservations and maps them', async () => {
    const { gateway } = setup()
    const room = { id: 9, name: 'P9', type: { id: 30, name: 'Parking' } }
    server.script(`GET ${BASE}/reservations`, {
      status: 200,
      body: [
        { id: 1, startDate: 10, endDate: 20, checkedIn: true, user: { id: 7 }, room },
        { id: 2, startDate: 10, endDate: 20, checkedIn: null, room },
        { id: 3, startDate: 10, endDate: 20, user: { id: 8 }, room },
      ],
    })
    const result = await gateway.reservations(7, 5, 25)
    expect(result.map((r) => [r.id, r.checkedIn])).toEqual([
      [1, true],
      [2, false],
    ])
    expect(result[0]).toEqual({
      id: 1,
      start: 10,
      end: 20,
      checkedIn: true,
      room: { id: 9, name: 'P9', typeId: 30 },
    })
    expect(server.requests[0].query).toEqual({
      userId: '7',
      startDate: '5',
      endDate: '25',
      selector: 'startDate,endDate,checkedIn,checkedOut,user(id),room(name,type)',
    })
  })

  it('posts the reservation body and maps the outcome', async () => {
    const { gateway } = setup()
    const req = { userId: 7, roomId: 1, centerId: 20, slot: { start: 100, end: 200 } }
    server.script(`POST ${BASE}/reservations`, { status: 200, body: { id: 1 } })
    expect(await gateway.reserve(req)).toEqual({ ok: true })
    expect(server.requests[0].query.selector).toBe('startDate,endDate,room(name)')
    expect(server.requests[0].body).toEqual({
      guests: [],
      notes: '',
      user: { id: 7 },
      startDate: 100,
      endDate: 200,
      allDay: false,
      selectedEvent: { id: 'reservations.Part_Day_Event' },
      center: { id: 20 },
      room: { id: 1 },
      numberOfPeople: 1,
      createdFrom: 'web',
    })

    server.script(`POST ${BASE}/reservations`, {
      status: 400,
      body: { errorDescription: 'reservations.error.Max_Lead_Time', error: 'x' },
    })
    expect(await gateway.reserve(req)).toEqual({
      ok: false,
      code: 'reservations.error.Max_Lead_Time',
    })
    server.script(`POST ${BASE}/reservations`, { status: 409, body: { error: 'conflict' } })
    expect(await gateway.reserve(req)).toEqual({ ok: false, code: 'conflict' })
    server.script(`POST ${BASE}/reservations`, { status: 404, body: '<html>' })
    expect(await gateway.reserve(req)).toEqual({ ok: false, code: '404' })
    server.script(`POST ${BASE}/reservations`, { status: 499, body: null })
    expect(await gateway.reserve(req)).toEqual({ ok: false, code: '499' })
  })

  it('reports a failed check-in with its code', async () => {
    const { gateway } = setup()
    server.script(`PUT ${BASE}/reservations/5/checkIn`, {
      status: 400,
      body: { errorDescription: 'too.early' },
    })
    expect(await gateway.checkIn(5)).toEqual({ ok: false, code: 'too.early' })
  })
})

describe('responses', () => {
  /** @type {[string, string, (g: ReturnType<typeof setup>['gateway']) => Promise<unknown>][]} */
  const reads = [
    ['/users/me', 'currentUser', (g) => g.currentUser()],
    ['/rooms', 'rooms', (g) => g.rooms([41])],
    ['/floors/41', 'shapes', (g) => g.shapes([41])],
    ['/reservations', 'reservations', (g) => g.reservations(7, 1, 2)],
    ['/buildings', 'buildings', (g) => g.buildings()],
    ['/buildings/10', 'building', (g) => g.building(10)],
    ['/floors', 'floorRoomTypes', (g) => g.floorRoomTypes(10)],
    ['/centers/20', 'centerRules', (g) => g.centerRules(20)],
    ['/rooms/types', 'typeRules', (g) => g.typeRules(30)],
    ['/rooms/', 'searchRooms', (g) => g.searchRooms('x')],
  ]

  it.each(reads)('fails %s (%s) on a non-2xx status', async (path, _name, call) => {
    const { gateway } = setup()
    server.script(`GET ${BASE}${path}`, { status: 500, body: {} })
    await expect(call(gateway)).rejects.toThrow(`GET ${path}: HTTP 500`)
  })

  it.each(reads)('rejects an unexpected body for %s (%s)', async (path, name, call) => {
    const { gateway } = setup()
    // An empty object is a legitimate (rule-less) centre.
    const bodies = ['<html>', null, {}, [null], [{}, null]].filter(
      (b) => !(name === 'centerRules' && typeof b === 'object' && b !== null && !Array.isArray(b)),
    )
    for (const body of bodies) {
      server.script(`GET ${BASE}${path}`, { status: 200, body })
      await expect(call(gateway)).rejects.toThrow(`GET ${path}: unexpected response`)
    }
  })
})

describe('directory gateway', () => {
  it('rejects a floor list where one floor lacks its rooms', async () => {
    const { gateway } = setup()
    server.script(`GET ${BASE}/floors`, { status: 200, body: [{ id: 1, rooms: [] }, { id: 2 }] })
    await expect(gateway.floorRoomTypes(10)).rejects.toThrow('GET /floors: unexpected response')
  })

  it('lists buildings', async () => {
    const { gateway } = setup()
    server.script(`GET ${BASE}/buildings`, {
      status: 200,
      body: [{ id: 10, code: 'HQ', name: 'Acme HQ', extra: 1 }],
    })
    expect(await gateway.buildings()).toEqual([{ id: 10, code: 'HQ', name: 'Acme HQ' }])
    expect(server.requests[0].query).toEqual({
      includeNonReservable: 'false',
      includeReservable: 'true',
      limit: '5000',
      module: 'reservation',
      orderBy: 'name',
      selector: 'code',
    })
  })

  it('returns all centers with their time zone', async () => {
    const { gateway } = setup()
    server.script(`GET ${BASE}/buildings/10`, {
      status: 200,
      body: {
        centers: [
          {
            id: 20,
            name: 'Reservations',
            module: 'reservation',
            timeZone: { ID: 'Europe/Madrid' },
          },
          { id: 21, name: 'Visitors', module: 'visitors' },
        ],
      },
    })
    const built = await gateway.building(10)
    expect(server.requests[0].query).toEqual({ selector: 'centers(module,timeZone(ID))' })
    expect(built).toEqual({
      centers: [
        { id: 20, name: 'Reservations', module: 'reservation', timeZone: 'Europe/Madrid' },
        { id: 21, name: 'Visitors', module: 'visitors', timeZone: null },
      ],
    })
  })

  it('counts reservable rooms per type in first-seen order', async () => {
    const { gateway } = setup()
    const t30 = { id: 30, name: 'Parking' }
    const t31 = { id: 31, name: 'Desk' }
    server.script(`GET ${BASE}/floors`, {
      status: 200,
      body: [
        {
          id: 41,
          name: 'P-1',
          rooms: [
            { id: 1, reservable: true, type: t31 },
            { id: 2, reservable: true, type: t30 },
            { id: 3, reservable: false, type: t30 },
            { id: 4, reservable: true, type: t31 },
          ],
        },
        { id: 42, name: 'P-2', rooms: [{ id: 5, reservable: false, type: t30 }] },
      ],
    })
    expect(await gateway.floorRoomTypes(10)).toEqual([
      {
        floorId: 41,
        floorName: 'P-1',
        types: [
          { id: 31, name: 'Desk', count: 2 },
          { id: 30, name: 'Parking', count: 1 },
        ],
      },
      { floorId: 42, floorName: 'P-2', types: [] },
    ])
    expect(server.requests[0].query).toEqual({
      buildingId: '10',
      hasReservable: 'true',
      orderBy: 'name',
      selector: 'rooms(reservable,type)',
    })
  })

  it('parses the center rules JSON string', async () => {
    const { gateway } = setup()
    server.script(`GET ${BASE}/centers/20`, {
      status: 200,
      body: {
        id: 20,
        name: 'C',
        rules:
          '{"centerId":20,"ruleList":[{"$type$":"MaxLeadTime","value":"8640m","roomTypeId":30}]}',
      },
    })
    expect(await gateway.centerRules(20)).toEqual([
      { type: 'MaxLeadTime', valueMinutes: 8640, roomTypeId: 30 },
    ])
    expect(server.requests[0].query).toEqual({ selector: 'rules' })
  })

  it('follows pagination of room types while a page is full', async () => {
    const { gateway } = setup()
    const rules = '{"ruleList":[{"$type$":"MaxLeadTime","value":"60m"}]}'
    const page = Array.from({ length: 100 }, (_, i) => ({ id: 1000 + i, name: 'x', rules: '{}' }))
    server.script(
      `GET ${BASE}/rooms/types`,
      { status: 200, body: page },
      { status: 200, body: [{ id: 30, name: 'Parking', rules }] },
    )
    expect(await gateway.typeRules(30)).toEqual([{ type: 'MaxLeadTime', valueMinutes: 60 }])
    expect(server.requests.map((r) => r.query.startAt)).toEqual([undefined, '100'])
    expect(server.requests[0].query).toMatchObject({ limit: '100', selector: 'rules' })
  })

  it('returns no rules for an unknown room type and stops on a short page', async () => {
    const { gateway } = setup()
    server.script(`GET ${BASE}/rooms/types`, {
      status: 200,
      body: [{ id: 31, name: 'Desk', rules: '{}' }],
    })
    expect(await gateway.typeRules(30)).toEqual([])
    expect(server.requests).toHaveLength(1)
  })

  it('encodes the search text', async () => {
    const { gateway } = setup()
    server.script(`GET ${BASE}/rooms/`, {
      status: 200,
      body: [{ id: 1, name: 'A 1', extra: true }],
    })
    expect(await gateway.searchRooms('A 1&x')).toEqual([{ id: 1, name: 'A 1' }])
    expect(server.requests[0].query).toEqual({
      limit: '50',
      includeNonReservable: 'false',
      includeReservable: 'true',
      search: 'A 1&x',
    })
  })
})

describe('sparse server data', () => {
  it('turns missing or null strings into empty ones in the directory', async () => {
    const { gateway } = setup()
    server.script(`GET ${BASE}/buildings`, {
      status: 200,
      body: [{ id: 10 }, { id: 11, code: null, name: null }, { id: 12, code: 'X', name: 'Y' }],
    })
    expect(await gateway.buildings()).toEqual([
      { id: 10, code: '', name: '' },
      { id: 11, code: '', name: '' },
      { id: 12, code: 'X', name: 'Y' },
    ])
    server.script(`GET ${BASE}/buildings/10`, {
      status: 200,
      body: { centers: [{ id: 20, module: 'reservation' }] },
    })
    expect(await gateway.building(10)).toEqual({
      centers: [{ id: 20, name: '', module: 'reservation', timeZone: null }],
    })
    server.script(`GET ${BASE}/floors`, {
      status: 200,
      body: [{ id: 41, rooms: [{ id: 1, reservable: true, type: { id: 30 } }] }],
    })
    expect(await gateway.floorRoomTypes(10)).toEqual([
      { floorId: 41, floorName: '', types: [{ id: 30, name: '', count: 1 }] },
    ])
    server.script(`GET ${BASE}/floors`, {
      status: 200,
      body: [
        {
          id: 41,
          name: 'P-1',
          rooms: [
            { id: 1, reservable: true },
            { id: 2, reservable: true, type: { id: 30, name: 'Parking' } },
          ],
        },
      ],
    })
    expect(await gateway.floorRoomTypes(10)).toEqual([
      { floorId: 41, floorName: 'P-1', types: [{ id: 30, name: 'Parking', count: 1 }] },
    ])
    server.script(`GET ${BASE}/rooms/`, { status: 200, body: [{ id: 1 }, { id: 2, name: null }] })
    expect(await gateway.searchRooms('x')).toEqual([
      { id: 1, name: '' },
      { id: 2, name: '' },
    ])
  })

  it('turns missing names into empty ones for the user, rooms and reservations', async () => {
    const { gateway } = setup()
    server.script(ME, { status: 200, body: { id: 7 } })
    expect(await gateway.currentUser()).toEqual({ id: 7, name: '' })
    server.script(`GET ${BASE}/rooms`, { status: 200, body: [{ id: 1, type: { id: 30 } }] })
    expect((await gateway.rooms([42]))[0]?.name).toBe('')
    server.script(`GET ${BASE}/reservations`, {
      status: 200,
      body: [{ id: 1, startDate: 1, endDate: 2, room: { id: 9, type: { id: 30 } } }],
    })
    expect((await gateway.reservations(7, 0, 5))[0]?.room).toEqual({ id: 9, name: '', typeId: 30 })
    server.script(`GET ${BASE}/reservations`, {
      status: 200,
      body: [
        { id: 1, startDate: 1, endDate: 2 },
        { id: 2, startDate: 1, endDate: 2, room: { id: 9, name: 'P9' } },
        { id: 3, startDate: 1, endDate: 2, room: { id: 9, name: 'P9', type: { id: 30 } } },
      ],
    })
    expect((await gateway.reservations(7, 0, 5)).map((r) => r.id)).toEqual([3])
  })
})
