/** @typedef {{start:number,end:number}} Slot  epoch ms */
/** @typedef {{id:number,name:string,floorId:number,typeId:number,sizeLabel:string,description:string,busy:Slot[]}} Room */
/** @typedef {{roomId:number,area:number,points:{x:number,y:number}[]}} RoomShape */
/** @typedef {{widthM:number,lengthM:number}} Footprint */
/** @typedef {{id:number,name:string,priority:number,free:boolean,footprint:Footprint|null}} Candidate */
/** @typedef {{id:number,start:number,end:number,checkedIn:boolean,room:{id:number,name:string,typeId:number,typeName:string}}} Reservation */
/** @typedef {{type:string,valueMinutes:number,roomTypeId?:number,roomId?:number,neighborhoodId?:number}} LeadRule */
/** @typedef {{mode:'manual'|'okta-push',email:string|null}} LoginConfig */
/** @typedef {{extraCaFile:string|null,spkiAllowlist:string[]}} TlsConfig */
/** @typedef {{centerId:number,roomTypeId:number,floorIds:number[],leadMinutes:number,sizeLabels:string[],skipIfDescription:boolean,minLengthM:number|null,minWidthM:number|null}} ParkingConfig */
/** @typedef {{roomId:number,name:string}} DeskConfig */
/**
 * @typedef {{
 *   baseUrl:string,
 *   login:LoginConfig,
 *   tls:TlsConfig,
 *   timeZone:string,
 *   weekdays:number[],
 *   start:string,
 *   end:string,
 *   parking:ParkingConfig,
 *   desk:DeskConfig|null,
 *   notify:'auto'|'none',
 *   retryWindowSeconds:number,
 * }} Config
 */

export {};
