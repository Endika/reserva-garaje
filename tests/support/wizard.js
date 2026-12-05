import { setupWizard } from '../../src/application/setupWizard.js'
import { makeConfig } from './config.js'
import { createFakeIoffice } from './fakeIoffice.js'
import { createFakeClock, createMemoryLogger, createScriptedPrompter } from './fakes.js'

export const connection = {
  baseUrl: 'https://acme.iofficeconnect.com',
  login: { mode: /** @type {'manual'|'okta-push'} */ ('manual'), email: null },
  tls: { extraCaFile: null, spkiAllowlist: /** @type {string[]} */ ([]) },
}
const BUILDING = { id: 10, code: 'MAD1', name: 'Madrid HQ' }
export const PARKING_CENTER = {
  id: 20,
  name: 'Parking',
  module: 'reservation',
  timeZone: 'Europe/Madrid',
}
export const MAINTENANCE_CENTER = { id: 21, name: 'Works', module: 'maintenance', timeZone: null }
const parkingType = (/** @type {number} */ count) => ({ id: 30, name: 'Parking Space', count })
export const room = (
  /** @type {number} */ id,
  /** @type {number} */ floorId,
  /** @type {string} */ sizeLabel,
  typeId = 30,
) => ({ id, name: `P${id}`, floorId, typeId, sizeLabel, description: '' })

/** @param {Record<string, any>} [data] */
export function buildOffice(data = {}) {
  const rooms = data.rooms ?? [
    room(1, 41, 'Large'),
    room(2, 42, 'Medium'),
    room(3, 43, 'Small'),
    room(4, 43, 'Large'),
    room(5, 44, '', 31),
    room(6, 42, 'Huge', 31),
  ]
  return createFakeIoffice({
    rooms,
    user: data.user,
    clock: createFakeClock(0),
    leadMinutes: 8640,
    directory: {
      buildings: data.buildings ?? [BUILDING, { id: 11, code: 'BCN1', name: 'Barcelona' }],
      details: { 10: { centers: data.centers ?? [PARKING_CENTER, MAINTENANCE_CENTER] } },
      floorTypes: {
        10: data.floorTypes ?? [
          { floorId: 41, floorName: '-01', types: [parkingType(20)] },
          { floorId: 42, floorName: '-02', types: [parkingType(21)] },
          { floorId: 43, floorName: '-03', types: [parkingType(25)] },
          { floorId: 44, floorName: '0', types: [{ id: 31, name: 'Workstation', count: 5 }] },
        ],
      },
      centerRules: data.centerRules ?? {
        20: [{ type: 'MaxLeadTime', valueMinutes: 8640, roomTypeId: 30 }],
      },
      typeRules: data.typeRules ?? {},
      searchable: data.searchable ?? [
        { id: 99, name: 'Desk 12' },
        { id: 98, name: 'Desk 13' },
      ],
    },
  })
}

export const HAPPY = [
  'madrid',
  '1',
  '',
  '1',
  '2 3 1',
  '1,2',
  '4,85',
  '2.2',
  'Mon, wed',
  '08:45',
  '16:00',
  'desk 12',
  '1',
]

/** @param {string[]} answers @param {Record<string, any>} [data] */
export async function runWizard(answers, data) {
  const office = buildOffice(data)
  const prompter = createScriptedPrompter(answers)
  const out = createMemoryLogger()
  const config = await setupWizard(
    { directory: office.directory, gateway: office.gateway, prompter, say: out.info },
    connection,
  )
  return { config, asked: prompter.asked, lines: out.lines }
}

export const expected = makeConfig({
  parking: {
    centerId: 20,
    roomTypeId: 30,
    floorIds: [42, 43, 41],
    leadMinutes: 8640,
    sizeLabels: ['Large', 'Medium'],
    skipIfDescription: true,
    minLengthM: 4.85,
    minWidthM: 2.2,
  },
  desk: { roomId: 99, name: 'Desk 12' },
})
