import { NetworkError } from '../../src/application/errors.js'

/**
 * @param {{
 *   user?: {id:number,name:string},
 *   rooms: Omit<import('../../src/domain/types.js').Room,'busy'>[],
 *   shapes?: import('../../src/domain/types.js').RoomShape[],
 *   clock: {now(): number},
 *   leadMinutes: number,
 *   serverOffsetMs?: number,
 *   unfilteredReservations?: boolean,
 *   onRoomsCall?: () => void,
 *   directory?: {
 *     buildings?: {id:number,code:string,name:string}[],
 *     details?: Record<number, Awaited<ReturnType<import('../../src/application/ports.js').DirectoryGateway['building']>>>,
 *     floorTypes?: Record<number, Awaited<ReturnType<import('../../src/application/ports.js').DirectoryGateway['floorRoomTypes']>>>,
 *     centerRules?: Record<number, import('../../src/domain/types.js').LeadRule[]>,
 *     typeRules?: Record<number, import('../../src/domain/types.js').LeadRule[]>,
 *     searchable?: {id:number,name:string}[],
 *   },
 * }} options
 */
export function createFakeIoffice({
  user = { id: 7, name: 'Sam Doe' },
  rooms,
  shapes = [],
  clock,
  leadMinutes,
  serverOffsetMs = 0,
  unfilteredReservations = false,
  onRoomsCall = () => {},
  directory: directoryData = {},
}) {
  /** @type {{id:number,userId:number,roomId:number,centerId:number,start:number,end:number,checkedIn:boolean}[]} */
  const stored = []
  /** @type {{stored:boolean}|null} */
  let networkFailure = null
  let nextId = 1
  /** @type {Map<number, number>} */
  const reserveCalls = new Map()
  let shapesCalls = 0
  /** @type {{remaining:number, skip:number, make:()=>Error, only:string|null}|null} */
  let callFailure = null
  let roomsCalls = 0
  /** @type {{from:number,to:number}[]} */
  const reservationQueries = []
  /** @type {number[]} */
  const checkInCalls = []
  let checkInRefusedUntil = 0
  /** @type {number[]|null} */
  let checkInRefusedIds = null

  const failIfScheduled = (/** @type {string} */ method) => {
    if (
      callFailure &&
      callFailure.remaining > 0 &&
      (callFailure.only === null || callFailure.only === method)
    ) {
      if (callFailure.skip > 0) {
        callFailure.skip--
        return
      }
      callFailure.remaining--
      throw callFailure.make()
    }
  }

  const overlaps = (
    /** @type {{start:number,end:number}} */ a,
    /** @type {{start:number,end:number}} */ b,
  ) => a.start < b.end && a.end > b.start

  /** @type {import('../../src/application/ports.js').ReservationGateway} */
  const gateway = {
    currentUser: async () => user,
    serverOffsetMs: async () => serverOffsetMs,
    rooms: async (floorIds) => {
      roomsCalls++
      onRoomsCall()
      failIfScheduled('rooms')
      return rooms
        .filter((r) => floorIds.includes(r.floorId))
        .map((r) => ({
          ...r,
          busy: stored
            .filter((s) => s.roomId === r.id)
            .map((s) => ({ start: s.start, end: s.end })),
        }))
    },
    shapes: async () => {
      shapesCalls++
      failIfScheduled('shapes')
      return shapes
    },
    reservations: async (userId, fromMs, toMs) => {
      reservationQueries.push({ from: fromMs, to: toMs })
      failIfScheduled('reservations')
      return stored
        .filter(
          (s) =>
            s.userId === userId && (unfilteredReservations || (s.start < toMs && s.end > fromMs)),
        )
        .map((s) => {
          const room = rooms.find((r) => r.id === s.roomId)
          if (!room) throw new Error(`Unknown room ${s.roomId}`)
          return {
            id: s.id,
            start: s.start,
            end: s.end,
            checkedIn: s.checkedIn,
            room: {
              id: room.id,
              name: room.name,
              typeId: room.typeId,
            },
          }
        })
    },
    reserve: async ({ userId, roomId, centerId, slot }) => {
      reserveCalls.set(roomId, (reserveCalls.get(roomId) ?? 0) + 1)
      failIfScheduled('reserve')
      const failure = networkFailure
      networkFailure = null
      if (failure && !failure.stored) throw new NetworkError('connection reset')
      if (clock.now() < slot.start - leadMinutes * 60000) {
        return { ok: false, code: 'reservations.error.Max_Lead_Time' }
      }
      if (stored.some((s) => s.roomId === roomId && overlaps(s, slot))) {
        return { ok: false, code: 'reservations.error.Room_Unavailable' }
      }
      stored.push({
        id: nextId++,
        userId,
        roomId,
        centerId,
        start: slot.start,
        end: slot.end,
        checkedIn: false,
      })
      if (failure) throw new NetworkError('connection reset')
      return { ok: true }
    },
    checkIn: async (reservationId) => {
      checkInCalls.push(reservationId)
      failIfScheduled('checkIn')
      if (
        clock.now() < checkInRefusedUntil &&
        (checkInRefusedIds === null || checkInRefusedIds.includes(reservationId))
      )
        return { ok: false, code: 'reservations.error.Too_Early' }
      const found = stored.find((s) => s.id === reservationId)
      if (!found) return { ok: false, code: 'reservations.error.Not_Found' }
      found.checkedIn = true
      return { ok: true }
    },
  }

  /** @type {import('../../src/application/ports.js').DirectoryGateway} */
  const directory = {
    buildings: async () => directoryData.buildings ?? [],
    building: async (id) => {
      const details = directoryData.details?.[id]
      if (!details) throw new Error(`Unknown building ${id}`)
      return details
    },
    floorRoomTypes: async (buildingId) => directoryData.floorTypes?.[buildingId] ?? [],
    centerRules: async (centerId) => directoryData.centerRules?.[centerId] ?? [],
    typeRules: async (roomTypeId) => directoryData.typeRules?.[roomTypeId] ?? [],
    searchRooms: async (text) =>
      (directoryData.searchable ?? []).filter((r) =>
        r.name.toLowerCase().includes(text.toLowerCase()),
      ),
  }

  return {
    gateway,
    directory,
    stored,
    reserveCalls,
    shapesCalls: () => shapesCalls,
    roomsCalls: () => roomsCalls,
    failNextReserveWithNetworkError: (/** @type {{stored:boolean}} */ options) => {
      networkFailure = options
    },
    reservationQueries,
    checkInCalls,
    refuseCheckInUntil: (/** @type {number} */ ms, /** @type {number[]|null} */ ids = null) => {
      checkInRefusedUntil = ms
      checkInRefusedIds = ids
    },
    failNextCalls: (
      /** @type {number} */ n,
      /** @type {()=>Error} */ make,
      /** @type {string|null} */ only = null,
      /** @type {number} */ skip = 0,
    ) => {
      callFailure = { remaining: n, skip, make, only }
    },
    freeRoom: (/** @type {number} */ roomId, /** @type {{start:number,end:number}} */ slot) => {
      for (let i = stored.length - 1; i >= 0; i--) {
        const s = stored[i]
        if (s && s.roomId === roomId && overlaps(s, slot)) stored.splice(i, 1)
      }
    },
    takeRoom: (/** @type {number} */ roomId, /** @type {{start:number,end:number}} */ slot) => {
      stored.push({
        id: nextId++,
        userId: 999,
        roomId,
        centerId: 20,
        start: slot.start,
        end: slot.end,
        checkedIn: false,
      })
    },
  }
}
