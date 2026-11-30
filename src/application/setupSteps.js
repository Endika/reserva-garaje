import { isValidTimeZone } from '../domain/config.js';
import { leadMinutesFor } from '../domain/leadTime.js';
import { askChoice, askMany, askText } from './prompts.js';

const MAX_MATCHES = 20;
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_BY_TOKEN = new Map(DAYS.flatMap((day, i) => [[day, i], [String(i), i]]));
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** @typedef {{prompter: import('./ports.js').Prompter, logger: import('./ports.js').Logger}} Talk */

/** @param {Talk & {directory: import('./ports.js').DirectoryGateway}} deps @returns {Promise<number>} building id */
export async function pickBuilding({ directory, prompter, logger }) {
  const buildings = await directory.buildings();
  for (;;) {
    const text = String(await askText({ prompter }, 'Search your building (name or code)', {
      parse: (raw) => (raw === '' ? undefined : raw.toLowerCase()),
    }));
    const matches = buildings.filter((b) => b.name.toLowerCase().includes(text) || b.code.toLowerCase().includes(text));
    if (matches.length === 0) {
      logger.info(`No building matches "${text}"`);
    } else if (matches.length > MAX_MATCHES) {
      logger.info('Too many matches, be more specific');
    } else {
      return askChoice({ prompter, logger }, 'Which building?', matches.map((b) => ({ label: `${b.name} (${b.code})`, value: b.id })));
    }
  }
}

/** @param {Talk & {directory: import('./ports.js').DirectoryGateway}} deps @param {number} buildingId */
export async function pickCenter({ directory, prompter, logger }, buildingId) {
  const { centers } = await directory.building(buildingId);
  const reservation = centers.filter((c) => c.module === 'reservation');
  const [only] = reservation;
  if (!only) throw new Error('This building has no reservation center');
  const center = reservation.length === 1
    ? only
    : await askChoice({ prompter, logger }, 'Which reservation center?', reservation.map((c) => ({ label: c.name, value: c })));
  const timeZone = String(await askText({ prompter }, 'Time zone', {
    fallback: center.timeZone ?? 'UTC',
    parse: (raw) => (isValidTimeZone(raw) ? raw : undefined),
  }));
  return { centerId: center.id, timeZone };
}

/** @param {Talk & {directory: import('./ports.js').DirectoryGateway}} deps @param {number} buildingId */
export async function pickRoomTypeAndFloors({ directory, prompter, logger }, buildingId) {
  const floors = await directory.floorRoomTypes(buildingId);
  /** @type {Map<number,{name:string,count:number}>} */
  const totals = new Map();
  for (const floor of floors) {
    for (const type of floor.types) {
      const total = totals.get(type.id) ?? { name: type.name, count: 0 };
      total.count += type.count;
      totals.set(type.id, total);
    }
  }
  if (totals.size === 0) throw new Error('This building has no room types');
  const roomTypeId = await askChoice({ prompter, logger }, 'Which room type is a parking space?',
    [...totals].map(([id, t]) => ({ label: `${t.name} (${t.count} rooms)`, value: id })));
  const options = floors.flatMap((floor) => {
    const type = floor.types.find((t) => t.id === roomTypeId);
    return type ? [{ label: `${floor.floorName} (${type.count} rooms)`, value: floor.floorId }] : [];
  });
  // Stryker disable next-line ObjectLiteral: an omitted allowEmpty is falsy, same as false
  const floorIds = await askMany({ prompter, logger }, 'Floors to use, in order of preference', options, { allowEmpty: false });
  return { roomTypeId, floorIds };
}

/** @param {Talk & {directory: import('./ports.js').DirectoryGateway}} deps @param {number} centerId @param {number} roomTypeId */
export async function resolveLeadMinutes({ directory, prompter, logger }, centerId, roomTypeId) {
  const minutes = leadMinutesFor({
    centerRules: await directory.centerRules(centerId),
    typeRules: await directory.typeRules(roomTypeId),
    roomTypeId,
  });
  if (minutes !== null) {
    logger.info(`Bookings open ${minutes} minutes in advance`);
    return minutes;
  }
  return /** @type {number} */ (await askText({ prompter }, 'How many minutes in advance can a space be booked?', {
    parse: (raw) => (Number.isInteger(Number(raw)) && Number(raw) > 0 ? Number(raw) : undefined),
  }));
}

/** @param {string} raw @returns {number|null|undefined} */
const parseMetres = (raw) => {
  if (raw === '') return null;
  const metres = Number(raw.replace(',', '.'));
  return Number.isFinite(metres) && metres > 0 ? metres : undefined;
};

/**
 * @param {Talk & {gateway: import('./ports.js').ReservationGateway}} deps
 * @param {number[]} floorIds
 * @param {number} roomTypeId
 */
export async function pickSizes({ gateway, prompter, logger }, floorIds, roomTypeId) {
  const rooms = (await gateway.rooms(floorIds)).filter((r) => r.typeId === roomTypeId);
  /** @type {Map<string,number>} */
  const counts = new Map();
  for (const room of rooms) {
    if (room.sizeLabel !== '') counts.set(room.sizeLabel, (counts.get(room.sizeLabel) ?? 0) + 1);
  }
  /** @type {string[]} */
  let sizeLabels = [];
  if (counts.size === 0) {
    logger.info('These spaces have no size labels; any space will do');
  } else {
    sizeLabels = await askMany({ prompter, logger }, 'Sizes that fit your car, in order of preference (blank for any)',
      [...counts].map(([label, count]) => ({ label: `${label} (${count} rooms)`, value: label })), { allowEmpty: true });
  }
  const minLengthM = /** @type {number|null} */ (await askText({ prompter }, 'Minimum length in metres (blank for none)', { parse: parseMetres }));
  const minWidthM = /** @type {number|null} */ (await askText({ prompter }, 'Minimum width in metres (blank for none)', { parse: parseMetres }));
  return { sizeLabels, minLengthM, minWidthM };
}

/** @param {{prompter: import('./ports.js').Prompter, logger: import('./ports.js').Logger}} deps */
export async function askSchedule({ prompter, logger }) {
  const weekdays = /** @type {number[]} */ (await askText({ prompter }, 'Days you go to the office (e.g. mon,wed)', {
    parse: (raw) => {
      const days = raw.toLowerCase().split(/[,\s]+/).map((t) => DAY_BY_TOKEN.get(t));
      return days.every((d) => d !== undefined) ? [...new Set(days)].sort((a, b) => a - b) : undefined;
    },
  }));
  /** @param {string} raw */
  const parseTime = (raw) => (HHMM.test(raw) ? raw : undefined);
  for (;;) {
    const start = String(await askText({ prompter }, 'Start time (HH:MM)', { parse: parseTime }));
    const end = String(await askText({ prompter }, 'End time (HH:MM)', { parse: parseTime }));
    if (start < end) return { weekdays, start, end };
    logger.info('The start time must be earlier than the end time');
  }
}

/** @param {Talk & {directory: import('./ports.js').DirectoryGateway}} deps */
export async function pickDesk({ directory, prompter, logger }) {
  for (;;) {
    const text = String(await askText({ prompter }, 'Fixed desk to book as well? Type part of its name (blank for none)'));
    if (text === '') return null;
    const found = await directory.searchRooms(text);
    if (found.length === 0) {
      logger.info(`No room matches "${text}"`);
    } else {
      return askChoice({ prompter, logger }, 'Which desk?', found.map((r) => ({ label: r.name, value: { roomId: r.id, name: r.name } })));
    }
  }
}
