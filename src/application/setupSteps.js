import { HHMM, isValidTimeZone, startsBeforeEnd } from '../domain/config.js'
import { leadMinutesFor } from '../domain/leadTime.js'
import { askChoice, askMany, askText } from './prompts.js'

const MAX_MATCHES = 20
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const DAY_BY_TOKEN = new Map(
  DAYS.flatMap((day, i) => [
    [day, i],
    [String(i), i],
  ]),
)

/** @typedef {import('./prompts.js').Talk} Talk */

/** @param {Talk & {directory: import('./ports.js').DirectoryGateway}} deps @returns {Promise<number>} building id */
export async function pickBuilding({ directory, prompter, say }) {
  const buildings = await directory.buildings()
  for (;;) {
    const typed = String(
      await askText({ prompter }, 'Search your building (name or code)', {
        parse: (raw) => (raw === '' ? undefined : raw),
      }),
    )
    const needle = typed.toLowerCase()
    const matches = buildings.filter(
      (b) => b.name.toLowerCase().includes(needle) || b.code.toLowerCase().includes(needle),
    )
    if (matches.length === 0) {
      say(`No building matches "${typed}"`)
    } else if (matches.length > MAX_MATCHES) {
      say('Too many matches, be more specific')
    } else {
      return askChoice(
        { prompter, say },
        'Which building?',
        matches.map((b) => ({
          label: b.code === '' ? b.name : `${b.name} (${b.code})`,
          value: b.id,
        })),
      )
    }
  }
}

/** @param {Talk & {directory: import('./ports.js').DirectoryGateway}} deps @param {number} buildingId */
export async function pickCenter({ directory, prompter, say }, buildingId) {
  const { centers } = await directory.building(buildingId)
  const reservation = centers.filter((c) => c.module === 'reservation')
  const [only] = reservation
  if (!only) throw new Error('This building has no reservation center')
  const center =
    reservation.length === 1
      ? only
      : await askChoice(
          { prompter, say },
          'Which reservation center?',
          reservation.map((c) => ({ label: c.name, value: c })),
        )
  const suggested = isValidTimeZone(String(center.timeZone)) ? String(center.timeZone) : 'UTC'
  const timeZone = String(
    await askText({ prompter }, `Time zone [${suggested}]`, {
      fallback: suggested,
      parse: (raw) => (isValidTimeZone(raw) ? raw : undefined),
    }),
  )
  return { centerId: center.id, timeZone }
}

/** @param {Talk & {directory: import('./ports.js').DirectoryGateway}} deps @param {number} buildingId */
export async function pickRoomTypeAndFloors({ directory, prompter, say }, buildingId) {
  const floors = await directory.floorRoomTypes(buildingId)
  /** @type {Map<number,{name:string,count:number}>} */
  const totals = new Map()
  for (const floor of floors) {
    for (const type of floor.types) {
      const total = totals.get(type.id) ?? { name: type.name, count: 0 }
      total.count += type.count
      totals.set(type.id, total)
    }
  }
  if (totals.size === 0) throw new Error('This building has no room types')
  const roomTypeId = await askChoice(
    { prompter, say },
    'Which room type is a parking space?',
    [...totals].map(([id, t]) => ({ label: `${t.name} (${t.count} rooms)`, value: id })),
  )
  const options = floors.flatMap((floor) => {
    const type = floor.types.find((t) => t.id === roomTypeId)
    return type ? [{ label: `${floor.floorName} (${type.count} rooms)`, value: floor.floorId }] : []
  })
  const floorIds = await askMany(
    { prompter, say },
    'Floors to use, in order of preference',
    options,
  )
  return { roomTypeId, floorIds }
}

/** @param {Talk & {directory: import('./ports.js').DirectoryGateway}} deps @param {number} centerId @param {number} roomTypeId */
export async function resolveLeadMinutes({ directory, prompter, say }, centerId, roomTypeId) {
  const minutes = leadMinutesFor({
    centerRules: await directory.centerRules(centerId),
    typeRules: await directory.typeRules(roomTypeId),
    roomTypeId,
  })
  if (minutes !== null) {
    say(`Bookings open ${minutes} minutes in advance`)
    return minutes
  }
  return /** @type {number} */ (
    await askText({ prompter }, 'How many minutes in advance can a space be booked?', {
      parse: (raw) => (/^\d+$/.test(raw) && Number(raw) > 0 ? Number(raw) : undefined),
    })
  )
}

/** @param {string} raw @returns {number|null|undefined} */
const parseMetres = (raw) => {
  if (raw === '') return null
  const metres = /^\d+([.,]\d+)?$/.test(raw) ? Number(raw.replace(',', '.')) : 0
  return metres > 0 ? metres : undefined
}

/**
 * @param {Talk & {gateway: import('./ports.js').ReservationGateway}} deps
 * @param {number[]} floorIds
 * @param {number} roomTypeId
 */
export async function pickSizes({ gateway, prompter, say }, floorIds, roomTypeId) {
  const rooms = (await gateway.rooms(floorIds)).filter((r) => r.typeId === roomTypeId)
  /** @type {Map<string,number>} */
  const counts = new Map()
  for (const room of rooms) {
    if (room.sizeLabel !== '') counts.set(room.sizeLabel, (counts.get(room.sizeLabel) ?? 0) + 1)
  }
  /** @type {string[]} */
  let sizeLabels = []
  if (counts.size === 0) {
    say('These spaces have no size labels; any space will do')
  } else {
    sizeLabels = await askMany(
      { prompter, say },
      'Sizes that fit your car, in order of preference (blank for any)',
      [...counts].map(([label, count]) => ({ label: `${label} (${count} rooms)`, value: label })),
      { allowEmpty: true },
    )
  }
  const minLengthM = /** @type {number|null} */ (
    await askText({ prompter }, 'Minimum length in metres (blank for none)', { parse: parseMetres })
  )
  const minWidthM = /** @type {number|null} */ (
    await askText({ prompter }, 'Minimum width in metres (blank for none)', { parse: parseMetres })
  )
  return { sizeLabels, minLengthM, minWidthM }
}

/** @param {Talk} deps */
export async function askSchedule({ prompter, say }) {
  const weekdays = /** @type {number[]} */ (
    await askText({ prompter }, 'Days you go to the office (e.g. mon,wed)', {
      parse: (raw) => {
        const days = raw
          .toLowerCase()
          .split(/[,\s]+/)
          .map((t) => DAY_BY_TOKEN.get(t))
        return days.every((d) => d !== undefined)
          ? [...new Set(days)].sort((a, b) => a - b)
          : undefined
      },
    })
  )
  /** @param {string} raw */
  const parseTime = (raw) => (HHMM.test(raw) ? raw : undefined)
  for (;;) {
    const start = String(await askText({ prompter }, 'Start time (HH:MM)', { parse: parseTime }))
    const end = String(await askText({ prompter }, 'End time (HH:MM)', { parse: parseTime }))
    if (startsBeforeEnd(start, end)) return { weekdays, start, end }
    say('The start time must be earlier than the end time')
  }
}

/** @param {Talk & {directory: import('./ports.js').DirectoryGateway}} deps */
export async function pickDesk({ directory, prompter, say }) {
  for (;;) {
    const text = String(
      await askText(
        { prompter },
        'Fixed desk to book as well? Type part of its name (blank for none)',
      ),
    )
    if (text === '') return null
    const found = await directory.searchRooms(text)
    if (found.length === 0) {
      say(`No room matches "${text}"`)
    } else {
      return askChoice(
        { prompter, say },
        'Which desk?',
        found.map((r) => ({ label: r.name, value: { roomId: r.id, name: r.name } })),
      )
    }
  }
}
