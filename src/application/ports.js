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

/**
 * @typedef {{
 *   buildings(): Promise<{id:number,code:string,name:string}[]>,
 *   building(id:number): Promise<{floors:{id:number,name:string}[], centers:{id:number,name:string,module:string,timeZone:string|null}[]}>,
 *   floorRoomTypes(buildingId:number): Promise<{floorId:number,floorName:string,types:{id:number,name:string,count:number}[]}[]>,
 *   centerRules(centerId:number): Promise<import('../domain/types.js').LeadRule[]>,
 *   typeRules(roomTypeId:number): Promise<import('../domain/types.js').LeadRule[]>,
 *   searchRooms(text:string): Promise<{id:number,name:string}[]>,
 * }} DirectoryGateway
 */

/** @typedef {{token(opts:{allowLogin:boolean}): Promise<string>}} SessionProvider  throws SessionExpiredError */
/** @typedef {{notify(title:string, message:string): Promise<void>}} Notifier */
/** @typedef {{now(): number, sleep(ms:number): Promise<void>}} Clock */
/** @typedef {{info(message:string): void}} Logger */
/** @typedef {{ask(question:string): Promise<string>}} Prompter  resolves the raw line typed */

export {};
