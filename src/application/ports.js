/** @typedef {import('../domain/types.js').Slot} Slot */
/** @typedef {import('../domain/types.js').Room} Room */
/** @typedef {import('../domain/types.js').RoomShape} RoomShape */
/** @typedef {import('../domain/types.js').Reservation} Reservation */
/** @typedef {{ok:true}|{ok:false,code:string}} ReserveResult */

/**
 * `reserve` throws NetworkError when the outcome is unknown.
 * @typedef {{
 *   currentUser(): Promise<{id:number,name:string}>,
 *   serverOffsetMs(): Promise<number>,
 *   rooms(floorIds:number[]): Promise<Room[]>,
 *   shapes(floorIds:number[]): Promise<RoomShape[]>,
 *   reservations(userId:number, fromMs:number, toMs:number): Promise<Reservation[]>,
 *   reserve(req:{userId:number,roomId:number,centerId:number,slot:Slot}): Promise<ReserveResult>,
 *   checkIn(reservationId:number): Promise<ReserveResult>,
 * }} ReservationGateway
 */

/** @typedef {{token(opts:{allowLogin:boolean}): Promise<string>}} SessionProvider  throws SessionExpiredError */
/** @typedef {{notify(title:string, message:string): Promise<void>}} Notifier */
/** @typedef {{now(): number, sleep(ms:number): Promise<void>}} Clock */
/** @typedef {{info(message:string): void}} Logger */

export {};
