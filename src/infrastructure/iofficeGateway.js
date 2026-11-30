import { NetworkError, SessionExpiredError } from '../application/errors.js';
import { sizeLabelOf } from '../domain/candidates.js';
import { parseRules } from '../domain/leadTime.js';

const API = '/external/api/rest/v2';
const ATTEMPTS = 4;
const TIMEOUT_MS = 15000;
const PAGE_SIZE = 100;

/**
 * @param {{
 *   baseUrl:string,
 *   session:import('../application/ports.js').SessionProvider,
 *   clock:import('../application/ports.js').Clock,
 *   logger:import('../application/ports.js').Logger,
 *   reLogin:boolean,
 *   fetchImpl?:typeof fetch,
 * }} deps
 * @returns {import('../application/ports.js').ReservationGateway & import('../application/ports.js').DirectoryGateway}
 */
export function createIofficeGateway({ baseUrl, session, clock, logger, reLogin, fetchImpl = fetch }) {
  const root = baseUrl + API;
  /** @type {string|null} */
  let cachedToken = null;

  const token = async () => (cachedToken ??= await session.token({ allowLogin: true }));

  /**
   * @param {string} method
   * @param {string} path
   * @param {Record<string,string|number|boolean>} query
   * @param {unknown} body
   * @param {string} accessToken
   */
  async function attempt(method, path, query, body, accessToken) {
    const url = `${root}${path}?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]))}`;
    const hasBody = body !== undefined;
    const maxAttempts = method === 'POST' ? 1 : ATTEMPTS;
    for (let n = 1; ; n++) {
      try {
        const res = await fetchImpl(url, {
          method,
          headers: {
            'x-access-token': accessToken,
            accept: 'application/json',
            ...(hasBody ? { 'content-type': 'application/json;charset=UTF-8' } : {}),
          },
          body: hasBody ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const text = await res.text();
        /** @type {any} */
        let parsed = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          // keep the raw text
        }
        return { ok: res.ok, status: res.status, body: parsed, headers: res.headers };
      } catch {
        if (n >= maxAttempts) throw new NetworkError(`${method} ${path}: network failure`);
        logger.info(`${method} ${path}: network failure, retry ${n}/${ATTEMPTS - 1}`);
        await clock.sleep(300 * n);
      }
    }
  }

  /**
   * @param {string} method
   * @param {string} path
   * @param {Record<string,string|number|boolean>} [query]
   * @param {unknown} [body]
   */
  async function send(method, path, query = {}, body = undefined) {
    let res = await attempt(method, path, query, body, await token());
    if (res.status === 401) {
      cachedToken = await session.token({ allowLogin: reLogin });
      res = await attempt(method, path, query, body, cachedToken);
      if (res.status === 401) throw new SessionExpiredError(`${method} ${path}: session rejected`);
    }
    return res;
  }

  /**
   * @param {string} path
   * @param {Record<string,string|number|boolean>} [query]
   */
  async function read(path, query) {
    const res = await send('GET', path, query);
    if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status}`);
    return { body: res.body, headers: res.headers };
  }

  /** @param {{ok:boolean,status:number,body:any}} res @returns {import('../application/ports.js').ReserveResult} */
  const outcome = (res) =>
    res.ok
      ? { ok: true }
      : { ok: false, code: res.body?.errorDescription || res.body?.error || String(res.status) };

  const meQuery = { selector: 'id,name' };

  return {
    async currentUser() {
      const { body } = await read('/users/me', meQuery);
      return { id: body.id, name: body.name };
    },

    async serverOffsetMs() {
      await token();
      const t0 = clock.now();
      const { headers } = await read('/users/me', meQuery);
      const t1 = clock.now();
      return Date.parse(String(headers.get('date'))) - (t0 + t1) / 2;
    },

    async rooms(floorIds) {
      const out = [];
      for (const f of floorIds) {
        const { body } = await read('/rooms', {
          floorId: f,
          includeReservable: true,
          includeNonReservable: false,
          limit: 1000,
          selector: 'name,longDescription,description,type,anonymousReservations(startDate,endDate)',
        });
        for (const r of body) {
          out.push({
            id: r.id,
            name: r.name,
            floorId: f,
            typeId: r.type?.id,
            sizeLabel: sizeLabelOf(r.longDescription),
            description: (r.description ?? '').replace(/<[^>]*>/g, '').trim(),
            busy: (r.anonymousReservations ?? []).map((/** @type {any} */ a) => ({ start: a.startDate, end: a.endDate })),
          });
        }
      }
      return out;
    },

    async shapes(floorIds) {
      const out = [];
      for (const f of floorIds) {
        const { body } = await read(`/floors/${f}`, {
          limit: 1000,
          selector: 'rooms(name,area,type,metaData(points(x,y)))',
        });
        for (const r of body.rooms) {
          const points = r.metaData?.points;
          if (typeof r.area === 'number' && Array.isArray(points)) {
            out.push({ roomId: r.id, area: r.area, points: points.map((/** @type {any} */ p) => ({ x: p.x, y: p.y })) });
          }
        }
      }
      return out;
    },

    async reservations(userId, fromMs, toMs) {
      const { body } = await read('/reservations', {
        userId,
        startDate: fromMs,
        endDate: toMs,
        selector: 'startDate,endDate,checkedIn,checkedOut,user(id),room(name,type)',
      });
      return body
        .filter((/** @type {any} */ r) => !r.user || r.user.id === userId)
        .map((/** @type {any} */ r) => ({
          id: r.id,
          start: r.startDate,
          end: r.endDate,
          checkedIn: Boolean(r.checkedIn),
          room: { id: r.room.id, name: r.room.name, typeId: r.room.type.id, typeName: r.room.type.name },
        }));
    },

    async reserve({ userId, roomId, centerId, slot }) {
      const res = await send('POST', '/reservations', { selector: 'startDate,endDate,room(name)' }, {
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
      });
      return outcome(res);
    },

    async checkIn(reservationId) {
      return outcome(await send('PUT', `/reservations/${reservationId}/checkIn`));
    },

    async buildings() {
      const { body } = await read('/buildings', {
        includeNonReservable: false,
        includeReservable: true,
        limit: 5000,
        module: 'reservation',
        orderBy: 'name',
        selector: 'code',
      });
      return body.map((/** @type {any} */ b) => ({ id: b.id, code: b.code, name: b.name }));
    },

    async building(id) {
      const { body } = await read(`/buildings/${id}`, { selector: 'centers(module,timeZone(ID)),floors(drawingAvailable)' });
      return {
        floors: body.floors.map((/** @type {any} */ f) => ({ id: f.id, name: f.name })),
        centers: body.centers.map((/** @type {any} */ c) => ({
          id: c.id,
          name: c.name,
          module: c.module,
          timeZone: c.timeZone?.ID ?? null,
        })),
      };
    },

    async floorRoomTypes(buildingId) {
      const { body } = await read('/floors', {
        buildingId,
        hasReservable: true,
        orderBy: 'name',
        selector: 'rooms(reservable,type)',
      });
      return body.map((/** @type {any} */ f) => {
        /** @type {Map<number,{id:number,name:string,count:number}>} */
        const types = new Map();
        for (const r of f.rooms) {
          if (r.reservable !== true) continue;
          const t = types.get(r.type.id) ?? { id: r.type.id, name: r.type.name, count: 0 };
          t.count++;
          types.set(t.id, t);
        }
        return { floorId: f.id, floorName: f.name, types: [...types.values()] };
      });
    },

    async centerRules(centerId) {
      const { body } = await read(`/centers/${centerId}`, { selector: 'rules' });
      return parseRules(body.rules);
    },

    async typeRules(roomTypeId) {
      for (let startAt = 0; ; startAt += PAGE_SIZE) {
        const { body } = await read('/rooms/types', {
          limit: PAGE_SIZE,
          selector: 'rules',
          ...(startAt > 0 ? { startAt } : {}),
        });
        const found = body.find((/** @type {any} */ t) => t.id === roomTypeId);
        if (found) return parseRules(found.rules);
        if (body.length !== PAGE_SIZE) return [];
      }
    },

    async searchRooms(text) {
      const { body } = await read('/rooms/', {
        limit: 50,
        includeNonReservable: false,
        includeReservable: true,
        search: text,
      });
      return body.map((/** @type {any} */ r) => ({ id: r.id, name: r.name }));
    },
  };
}
