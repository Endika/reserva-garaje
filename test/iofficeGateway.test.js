import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createIofficeGateway } from '../src/infrastructure/iofficeGateway.js';
import { NetworkError, SessionExpiredError } from '../src/application/errors.js';
import { createFakeClock, createMemoryLogger } from './support/fakes.js';
import { startHttpServer } from './support/httpServer.js';

const BASE = '/external/api/rest/v2';
/** @type {Awaited<ReturnType<typeof startHttpServer>>} */
let server;
beforeAll(async () => {
  server = await startHttpServer();
});
afterAll(() => server.close());
beforeEach(() => server.reset());

function setup(/** @type {{reLogin?:boolean, fetchImpl?:typeof fetch, tokenFails?:boolean}} */ opts = {}) {
  const clock = createFakeClock(1_000_000);
  const logger = createMemoryLogger();
  /** @type {boolean[]} */
  const allowLogin = [];
  const session = {
    token: async (/** @type {{allowLogin:boolean}} */ o) => {
      allowLogin.push(o.allowLogin);
      if (opts.tokenFails) throw new SessionExpiredError('expired');
      return `t${allowLogin.length}`;
    },
  };
  const gateway = createIofficeGateway({
    baseUrl: server.baseUrl,
    session,
    clock,
    logger,
    reLogin: opts.reLogin ?? true,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
  return { gateway, clock, logger, allowLogin };
}

const ME = `GET ${BASE}/users/me`;

describe('transport', () => {
  it('sends the token and accept headers, and a content type only with a body', async () => {
    const { gateway, allowLogin } = setup();
    server.script(ME, { status: 200, body: { id: 7, name: 'Sam Doe' } });
    server.script(`POST ${BASE}/reservations`, { status: 200, body: {} });
    expect(await gateway.currentUser()).toEqual({ id: 7, name: 'Sam Doe' });
    await gateway.reserve({ userId: 7, roomId: 1, centerId: 20, slot: { start: 1, end: 2 } });
    const [get, post] = server.requests;
    expect(get.query.selector).toBe('id,name');
    expect(get.headers['x-access-token']).toBe('t1');
    expect(get.headers.accept).toBe('application/json');
    expect(get.headers['content-type']).toBeUndefined();
    expect(post.headers['content-type']).toBe('application/json;charset=UTF-8');
    expect(allowLogin).toEqual([true]);
  });

  it('retries a GET and a PUT after transport failures with growing backoff', async () => {
    const { gateway, clock, logger } = setup();
    const t0 = clock.now();
    server.script(ME, { destroy: true }, { destroy: true }, { status: 200, body: { id: 7, name: 'Sam Doe' } });
    expect(await gateway.currentUser()).toEqual({ id: 7, name: 'Sam Doe' });
    expect(server.requests).toHaveLength(3);
    expect(clock.now() - t0).toBe(300 + 600);
    expect(logger.lines).toEqual(['GET /users/me: network failure, retry 1/3', 'GET /users/me: network failure, retry 2/3']);

    server.reset();
    server.script(`PUT ${BASE}/reservations/5/checkIn`, { destroy: true }, { status: 200 });
    expect(await gateway.checkIn(5)).toEqual({ ok: true });
    expect(server.requests).toHaveLength(2);
  });

  it('gives up after four attempts with a NetworkError', async () => {
    const { gateway } = setup();
    server.script(ME, { destroy: true });
    await expect(gateway.currentUser()).rejects.toThrow(new NetworkError('GET /users/me: network failure'));
    expect(server.requests).toHaveLength(4);
  });

  it('never retries a POST', async () => {
    const { gateway } = setup();
    server.script(`POST ${BASE}/reservations`, { destroy: true });
    await expect(gateway.reserve({ userId: 7, roomId: 1, centerId: 20, slot: { start: 1, end: 2 } })).rejects.toBeInstanceOf(NetworkError);
    expect(server.requests).toHaveLength(1);
  });

  it('fetches a new token after a 401 and repeats the request', async () => {
    const { gateway, allowLogin } = setup({ reLogin: false });
    server.script(ME, { status: 401 }, { status: 200, body: { id: 7, name: 'Sam Doe' } });
    expect(await gateway.currentUser()).toEqual({ id: 7, name: 'Sam Doe' });
    expect(server.requests.map((r) => r.headers['x-access-token'])).toEqual(['t1', 't2']);
    expect(allowLogin).toEqual([true, false]);
  });

  it('throws SessionExpiredError on a second 401', async () => {
    const { gateway } = setup();
    server.script(ME, { status: 401 });
    await expect(gateway.currentUser()).rejects.toThrow(new SessionExpiredError('GET /users/me: session rejected'));
    expect(server.requests).toHaveLength(2);
  });

  it('lets a SessionExpiredError from the session propagate', async () => {
    const { gateway } = setup({ tokenFails: true });
    await expect(gateway.currentUser()).rejects.toBeInstanceOf(SessionExpiredError);
  });

  it('reports a failed read by method, path and status only, and never leaks the token', async () => {
    const { gateway, logger } = setup();
    server.script(`GET ${BASE}/buildings`, { status: 500, body: 'boom' });
    server.script(`GET ${BASE}/rooms/`, { destroy: true });
    /** @type {string[]} */
    const messages = [];
    for (const call of [() => gateway.buildings(), () => gateway.searchRooms('x')]) {
      await call().catch((e) => messages.push(e.message));
    }
    expect(messages[0]).toBe(`GET /buildings: HTTP 500`);
    expect([...messages, ...logger.lines].some((m) => m.includes('t1'))).toBe(false);
    expect(logger.lines.length).toBeGreaterThan(0);
  });

  it('computes the server offset from the date header and the request midpoint', async () => {
    const clock = createFakeClock(Date.parse('2026-01-01T00:00:00Z'));
    const fetchImpl = /** @type {typeof fetch} */ ((url, init) => {
      clock.advance(2000);
      return fetch(url, init);
    });
    const gateway = createIofficeGateway({
      baseUrl: server.baseUrl,
      session: { token: async () => 'tok' },
      clock,
      logger: createMemoryLogger(),
      reLogin: true,
      fetchImpl,
    });
    server.script(ME, { status: 200, body: {}, headers: { date: 'Thu, 01 Jan 2026 00:00:11 GMT' } });
    expect(await gateway.serverOffsetMs()).toBe(10_000);
  });
});

describe('reservation gateway', () => {
  it('maps rooms per floor in the given order', async () => {
    const { gateway } = setup();
    const room = (/** @type {number} */ id, /** @type {any} */ extra = {}) => ({ id, name: `P${id}`, type: { id: 30, name: 'Parking' }, ...extra });
    server.script(
      `GET ${BASE}/rooms`,
      { status: 200, body: [room(1, { longDescription: '<p>&nbsp;</p><p>Large </p>', description: '<b>Near lift</b> ', anonymousReservations: [{ startDate: 10, endDate: 20 }] })] },
      { status: 200, body: [{ id: 2, name: 'P2' }] },
    );
    const rooms = await gateway.rooms([42, 41]);
    expect(rooms).toEqual([
      { id: 1, name: 'P1', floorId: 42, typeId: 30, sizeLabel: 'Large', description: 'Near lift', busy: [{ start: 10, end: 20 }] },
      { id: 2, name: 'P2', floorId: 41, typeId: undefined, sizeLabel: '', description: '', busy: [] },
    ]);
    expect(server.requests.map((r) => r.query.floorId)).toEqual(['42', '41']);
    expect(server.requests[0].query).toMatchObject({
      includeReservable: 'true',
      includeNonReservable: 'false',
      limit: '1000',
      selector: 'name,longDescription,description,type,anonymousReservations(startDate,endDate)',
    });
  });

  it('maps shapes and skips rooms without numeric area or points', async () => {
    const { gateway } = setup();
    server.script(`GET ${BASE}/floors/41`, {
      status: 200,
      body: {
        rooms: [
          { id: 1, area: 12.5, metaData: { points: [{ x: 0, y: 0 }, { x: 1, y: 2 }] } },
          { id: 2, area: 9, metaData: {} },
          { id: 3, metaData: { points: [] } },
          { id: 4, area: 3 },
        ],
      },
    });
    expect(await gateway.shapes([41])).toEqual([{ roomId: 1, area: 12.5, points: [{ x: 0, y: 0 }, { x: 1, y: 2 }] }]);
    expect(server.requests[0].query).toEqual({ limit: '1000', selector: 'rooms(name,area,type,metaData(points(x,y)))' });
  });

  it('keeps only the own reservations and maps them', async () => {
    const { gateway } = setup();
    const room = { id: 9, name: 'P9', type: { id: 30, name: 'Parking' } };
    server.script(`GET ${BASE}/reservations`, {
      status: 200,
      body: [
        { id: 1, startDate: 10, endDate: 20, checkedIn: true, user: { id: 7 }, room },
        { id: 2, startDate: 10, endDate: 20, checkedIn: null, room },
        { id: 3, startDate: 10, endDate: 20, user: { id: 8 }, room },
      ],
    });
    const result = await gateway.reservations(7, 5, 25);
    expect(result.map((r) => [r.id, r.checkedIn])).toEqual([[1, true], [2, false]]);
    expect(result[0]).toEqual({ id: 1, start: 10, end: 20, checkedIn: true, room: { id: 9, name: 'P9', typeId: 30, typeName: 'Parking' } });
    expect(server.requests[0].query).toEqual({
      userId: '7',
      startDate: '5',
      endDate: '25',
      selector: 'startDate,endDate,checkedIn,checkedOut,user(id),room(name,type)',
    });
  });

  it('posts the reservation body and maps the outcome', async () => {
    const { gateway } = setup();
    const req = { userId: 7, roomId: 1, centerId: 20, slot: { start: 100, end: 200 } };
    server.script(`POST ${BASE}/reservations`, { status: 200, body: { id: 1 } });
    expect(await gateway.reserve(req)).toEqual({ ok: true });
    expect(server.requests[0].query.selector).toBe('startDate,endDate,room(name)');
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
    });

    server.script(`POST ${BASE}/reservations`, { status: 400, body: { errorDescription: 'reservations.error.Max_Lead_Time', error: 'x' } });
    expect(await gateway.reserve(req)).toEqual({ ok: false, code: 'reservations.error.Max_Lead_Time' });
    server.script(`POST ${BASE}/reservations`, { status: 409, body: { error: 'conflict' } });
    expect(await gateway.reserve(req)).toEqual({ ok: false, code: 'conflict' });
    server.script(`POST ${BASE}/reservations`, { status: 502, body: '<html>' });
    expect(await gateway.reserve(req)).toEqual({ ok: false, code: '502' });
    server.script(`POST ${BASE}/reservations`, { status: 500, body: null });
    expect(await gateway.reserve(req)).toEqual({ ok: false, code: '500' });
  });

  it.each([[200, true], [299, true], [300, false]])('treats HTTP %i as ok=%s', async (status, ok) => {
    const { gateway } = setup();
    server.script(`PUT ${BASE}/reservations/5/checkIn`, { status });
    expect((await gateway.checkIn(5)).ok).toBe(ok);
  });

  it.each([[300], [404]])('fails a read on HTTP %i', async (status) => {
    const { gateway } = setup();
    server.script(`GET ${BASE}/users/me`, { status, body: {} });
    await expect(gateway.currentUser()).rejects.toThrow(`GET /users/me: HTTP ${status}`);
  });

  it('reports a failed check-in with its code', async () => {
    const { gateway } = setup();
    server.script(`PUT ${BASE}/reservations/5/checkIn`, { status: 400, body: { errorDescription: 'too.early' } });
    expect(await gateway.checkIn(5)).toEqual({ ok: false, code: 'too.early' });
  });
});

describe('directory gateway', () => {
  it('lists buildings', async () => {
    const { gateway } = setup();
    server.script(`GET ${BASE}/buildings`, { status: 200, body: [{ id: 10, code: 'HQ', name: 'Acme HQ', extra: 1 }] });
    expect(await gateway.buildings()).toEqual([{ id: 10, code: 'HQ', name: 'Acme HQ' }]);
    expect(server.requests[0].query).toEqual({
      includeNonReservable: 'false',
      includeReservable: 'true',
      limit: '5000',
      module: 'reservation',
      orderBy: 'name',
      selector: 'code',
    });
  });

  it('returns floors and all centers with their time zone', async () => {
    const { gateway } = setup();
    server.script(`GET ${BASE}/buildings/10`, {
      status: 200,
      body: {
        floors: [{ id: 41, name: 'P-1', drawingAvailable: true }],
        centers: [
          { id: 20, name: 'Reservations', module: 'reservation', timeZone: { ID: 'Europe/Madrid' } },
          { id: 21, name: 'Visitors', module: 'visitors' },
        ],
      },
    });
    const built = await gateway.building(10);
    expect(server.requests[0].query).toEqual({ selector: 'centers(module,timeZone(ID)),floors(drawingAvailable)' });
    expect(built).toEqual({
      floors: [{ id: 41, name: 'P-1' }],
      centers: [
        { id: 20, name: 'Reservations', module: 'reservation', timeZone: 'Europe/Madrid' },
        { id: 21, name: 'Visitors', module: 'visitors', timeZone: null },
      ],
    });
  });

  it('counts reservable rooms per type in first-seen order', async () => {
    const { gateway } = setup();
    const t30 = { id: 30, name: 'Parking' };
    const t31 = { id: 31, name: 'Desk' };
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
    });
    expect(await gateway.floorRoomTypes(10)).toEqual([
      { floorId: 41, floorName: 'P-1', types: [{ id: 31, name: 'Desk', count: 2 }, { id: 30, name: 'Parking', count: 1 }] },
      { floorId: 42, floorName: 'P-2', types: [] },
    ]);
    expect(server.requests[0].query).toEqual({ buildingId: '10', hasReservable: 'true', orderBy: 'name', selector: 'rooms(reservable,type)' });
  });

  it('parses the center rules JSON string', async () => {
    const { gateway } = setup();
    server.script(`GET ${BASE}/centers/20`, {
      status: 200,
      body: { id: 20, name: 'C', rules: '{"centerId":20,"ruleList":[{"$type$":"MaxLeadTime","value":"8640m","roomTypeId":30}]}' },
    });
    expect(await gateway.centerRules(20)).toEqual([{ type: 'MaxLeadTime', valueMinutes: 8640, roomTypeId: 30 }]);
    expect(server.requests[0].query).toEqual({ selector: 'rules' });
  });

  it('follows pagination of room types while a page is full', async () => {
    const { gateway } = setup();
    const rules = '{"ruleList":[{"$type$":"MaxLeadTime","value":"60m"}]}';
    const page = Array.from({ length: 100 }, (_, i) => ({ id: 1000 + i, name: 'x', rules: '{}' }));
    server.script(`GET ${BASE}/rooms/types`, { status: 200, body: page }, { status: 200, body: [{ id: 30, name: 'Parking', rules }] });
    expect(await gateway.typeRules(30)).toEqual([{ type: 'MaxLeadTime', valueMinutes: 60 }]);
    expect(server.requests.map((r) => r.query.startAt)).toEqual([undefined, '100']);
    expect(server.requests[0].query).toMatchObject({ limit: '100', selector: 'rules' });
  });

  it('returns no rules for an unknown room type and stops on a short page', async () => {
    const { gateway } = setup();
    server.script(`GET ${BASE}/rooms/types`, { status: 200, body: [{ id: 31, name: 'Desk', rules: '{}' }] });
    expect(await gateway.typeRules(30)).toEqual([]);
    expect(server.requests).toHaveLength(1);
  });

  it('encodes the search text', async () => {
    const { gateway } = setup();
    server.script(`GET ${BASE}/rooms/`, { status: 200, body: [{ id: 1, name: 'A 1', extra: true }] });
    expect(await gateway.searchRooms('A 1&x')).toEqual([{ id: 1, name: 'A 1' }]);
    expect(server.requests[0].query).toEqual({
      limit: '50',
      includeNonReservable: 'false',
      includeReservable: 'true',
      search: 'A 1&x',
    });
  });
});
