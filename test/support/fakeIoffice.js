import { NetworkError } from '../../src/application/errors.js';

const TYPE_NAMES = new Map([
  [30, 'Parking'],
  [31, 'Desk'],
]);

/**
 * @param {{
 *   user?: {id:number,name:string},
 *   rooms: Omit<import('../../src/domain/types.js').Room,'busy'>[],
 *   shapes?: import('../../src/domain/types.js').RoomShape[],
 *   clock: {now(): number},
 *   leadMinutes: number,
 *   serverOffsetMs?: number,
 * }} options
 */
export function createFakeIoffice({
  user = { id: 7, name: 'Sam Doe' },
  rooms,
  shapes = [],
  clock,
  leadMinutes,
  serverOffsetMs = 0,
}) {
  /** @type {{id:number,userId:number,roomId:number,centerId:number,start:number,end:number,checkedIn:boolean}[]} */
  const stored = [];
  /** @type {{stored:boolean}|null} */
  let networkFailure = null;
  let nextId = 1;
  /** @type {Map<number, number>} */
  const reserveCalls = new Map();
  let shapesCalls = 0;
  let reservationsFailures = 0;
  /** @type {{remaining:number, make:()=>Error}|null} */
  let callFailure = null;
  /** @type {{from:number,to:number}[]} */
  const reservationQueries = [];
  /** @type {number[]} */
  const checkInCalls = [];
  let checkInRefusedUntil = 0;

  const failIfScheduled = () => {
    if (callFailure && callFailure.remaining > 0) {
      callFailure.remaining--;
      throw callFailure.make();
    }
  };

  const overlaps = (/** @type {{start:number,end:number}} */ a, /** @type {{start:number,end:number}} */ b) =>
    a.start < b.end && a.end > b.start;

  /** @type {import('../../src/application/ports.js').ReservationGateway} */
  const gateway = {
    currentUser: async () => user,
    serverOffsetMs: async () => serverOffsetMs,
    rooms: async (floorIds) => {
      failIfScheduled();
      return rooms
        .filter((r) => floorIds.includes(r.floorId))
        .map((r) => ({
          ...r,
          busy: stored.filter((s) => s.roomId === r.id).map((s) => ({ start: s.start, end: s.end })),
        }));
    },
    shapes: async () => {
      shapesCalls++;
      return shapes;
    },
    reservations: async (userId, fromMs, toMs) => {
      failIfScheduled();
      reservationQueries.push({ from: fromMs, to: toMs });
      if (reservationsFailures > 0) {
        reservationsFailures--;
        throw new NetworkError('connection reset');
      }
      return stored
        .filter((s) => s.userId === userId && s.start < toMs && s.end > fromMs)
        .map((s) => {
          const room = rooms.find((r) => r.id === s.roomId);
          if (!room) throw new Error(`Unknown room ${s.roomId}`);
          return {
            id: s.id,
            start: s.start,
            end: s.end,
            checkedIn: s.checkedIn,
            room: {
              id: room.id,
              name: room.name,
              typeId: room.typeId,
              typeName: TYPE_NAMES.get(room.typeId) ?? 'Other',
            },
          };
        });
    },
    reserve: async ({ userId, roomId, centerId, slot }) => {
      reserveCalls.set(roomId, (reserveCalls.get(roomId) ?? 0) + 1);
      const failure = networkFailure;
      networkFailure = null;
      if (failure && !failure.stored) throw new NetworkError('connection reset');
      if (clock.now() < slot.start - leadMinutes * 60000) {
        return { ok: false, code: 'reservations.error.Max_Lead_Time' };
      }
      if (stored.some((s) => s.roomId === roomId && overlaps(s, slot))) {
        return { ok: false, code: 'reservations.error.Room_Unavailable' };
      }
      stored.push({ id: nextId++, userId, roomId, centerId, start: slot.start, end: slot.end, checkedIn: false });
      if (failure) throw new NetworkError('connection reset');
      return { ok: true };
    },
    checkIn: async (reservationId) => {
      failIfScheduled();
      checkInCalls.push(reservationId);
      if (clock.now() < checkInRefusedUntil) return { ok: false, code: 'reservations.error.Too_Early' };
      const found = stored.find((s) => s.id === reservationId);
      if (!found) return { ok: false, code: 'reservations.error.Not_Found' };
      found.checkedIn = true;
      return { ok: true };
    },
  };

  return {
    gateway,
    stored,
    reserveCalls,
    shapesCalls: () => shapesCalls,
    failNextReservationsWithNetworkError: (/** @type {number} */ n) => {
      reservationsFailures = n;
    },
    failNextReserveWithNetworkError: (/** @type {{stored:boolean}} */ options) => {
      networkFailure = options;
    },
    reservationQueries,
    checkInCalls,
    refuseCheckInUntil: (/** @type {number} */ ms) => {
      checkInRefusedUntil = ms;
    },
    failNextCalls: (/** @type {number} */ n, /** @type {()=>Error} */ make) => {
      callFailure = { remaining: n, make };
    },
    freeRoom: (/** @type {number} */ roomId, /** @type {{start:number,end:number}} */ slot) => {
      for (let i = stored.length - 1; i >= 0; i--) {
        const s = stored[i];
        if (s && s.roomId === roomId && overlaps(s, slot)) stored.splice(i, 1);
      }
    },
    takeRoom: (/** @type {number} */ roomId, /** @type {{start:number,end:number}} */ slot) => {
      stored.push({ id: nextId++, userId: 999, roomId, centerId: 20, start: slot.start, end: slot.end, checkedIn: false });
    },
  };
}
