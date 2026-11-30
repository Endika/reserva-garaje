import { parseRules } from '../domain/leadTime.js';

const PAGE_SIZE = 100;

export const isObject = (/** @type {unknown} */ b) => b !== null && typeof b === 'object' && !Array.isArray(b);
export const isObjectArray = (/** @type {unknown} */ b) => Array.isArray(b) && b.every(isObject);

/** Servers omit or null optional strings; callers print and search them. @param {unknown} v */
export const plain = (v) => String(v ?? '');

/** @param {unknown} n */
export function intId(n) {
  if (!Number.isInteger(n)) throw new Error('invalid id');
  return /** @type {number} */ (n);
}

/**
 * @typedef {(path:string, query:Record<string,string|number|boolean>, check:(body:any)=>boolean) => Promise<{body:any,headers:Headers,t0:number,t1:number}>} Read
 */

/**
 * @param {Read} read
 * @returns {import('../application/ports.js').DirectoryGateway}
 */
export function createDirectory(read) {
  return {
    async buildings() {
      const { body } = await read(
        '/buildings',
        { includeNonReservable: false, includeReservable: true, limit: 5000, module: 'reservation', orderBy: 'name', selector: 'code' },
        isObjectArray,
      );
      return body.map((/** @type {any} */ b) => ({ id: b.id, code: plain(b.code), name: plain(b.name) }));
    },

    async building(id) {
      const { body } = await read(
        `/buildings/${intId(id)}`,
        { selector: 'centers(module,timeZone(ID)),floors(drawingAvailable)' },
        (b) => isObject(b) && isObjectArray(b.floors) && isObjectArray(b.centers),
      );
      return {
        floors: body.floors.map((/** @type {any} */ f) => ({ id: f.id, name: plain(f.name) })),
        centers: body.centers.map((/** @type {any} */ c) => ({
          id: c.id,
          name: plain(c.name),
          module: c.module,
          timeZone: c.timeZone?.ID ?? null,
        })),
      };
    },

    async floorRoomTypes(buildingId) {
      const { body } = await read(
        '/floors',
        { buildingId, hasReservable: true, orderBy: 'name', selector: 'rooms(reservable,type)' },
        (b) => isObjectArray(b) && b.every((/** @type {any} */ f) => isObjectArray(f.rooms)),
      );
      return body.map((/** @type {any} */ f) => {
        /** @type {Map<number,{id:number,name:string,count:number}>} */
        const types = new Map();
        for (const r of f.rooms) {
          if (r.reservable !== true) continue;
          const t = types.get(r.type.id) ?? { id: r.type.id, name: plain(r.type.name), count: 0 };
          t.count++;
          types.set(t.id, t);
        }
        return { floorId: f.id, floorName: plain(f.name), types: [...types.values()] };
      });
    },

    async centerRules(centerId) {
      const { body } = await read(`/centers/${intId(centerId)}`, { selector: 'rules' }, isObject);
      return parseRules(body.rules);
    },

    async typeRules(roomTypeId) {
      for (let startAt = 0; ; startAt += PAGE_SIZE) {
        const { body } = await read(
          '/rooms/types',
          { limit: PAGE_SIZE, selector: 'rules', ...(startAt > 0 ? { startAt } : {}) },
          isObjectArray,
        );
        const found = body.find((/** @type {any} */ t) => t.id === roomTypeId);
        if (found) return parseRules(found.rules);
        if (body.length !== PAGE_SIZE) return [];
      }
    },

    async searchRooms(text) {
      const { body } = await read(
        '/rooms/',
        { limit: 50, includeNonReservable: false, includeReservable: true, search: text },
        isObjectArray,
      );
      return body.map((/** @type {any} */ r) => ({ id: r.id, name: plain(r.name) }));
    },
  };
}
