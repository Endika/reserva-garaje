import { describe, expect, it } from 'vitest';
import { askConnection, setupWizard } from '../src/application/setupWizard.js';
import { makeConfig } from './support/config.js';
import { createFakeIoffice } from './support/fakeIoffice.js';
import { createFakeClock, createMemoryLogger, createScriptedPrompter } from './support/fakes.js';

const connection = {
  baseUrl: 'https://acme.iofficeconnect.com',
  login: { mode: /** @type {'manual'} */ ('manual'), email: null },
  tls: { extraCaFile: null, spkiAllowlist: /** @type {string[]} */ ([]) },
};
const BUILDING = { id: 10, code: 'MAD1', name: 'Madrid HQ' };
const PARKING_CENTER = { id: 20, name: 'Parking', module: 'reservation', timeZone: 'Europe/Madrid' };
const MAINTENANCE_CENTER = { id: 21, name: 'Works', module: 'maintenance', timeZone: null };
const parkingType = (/** @type {number} */ count) => ({ id: 30, name: 'Parking Space', count });
const room = (/** @type {number} */ id, /** @type {number} */ floorId, /** @type {string} */ sizeLabel, typeId = 30) =>
  ({ id, name: `P${id}`, floorId, typeId, sizeLabel, description: '' });

/** @param {Record<string, any>} [data] */
function build(data = {}) {
  const rooms = data.rooms ?? [room(1, 41, 'Large'), room(2, 42, 'Medium'), room(3, 43, 'Small'), room(4, 43, 'Large'), room(5, 44, '', 31), room(6, 42, 'Huge', 31)];
  const office = createFakeIoffice({
    rooms,
    clock: createFakeClock(0),
    leadMinutes: 8640,
    directory: {
      buildings: data.buildings ?? [BUILDING, { id: 11, code: 'BCN1', name: 'Barcelona' }],
      details: { 10: { floors: [], centers: data.centers ?? [PARKING_CENTER, MAINTENANCE_CENTER] } },
      floorTypes: {
        10: data.floorTypes ?? [
          { floorId: 41, floorName: '-01', types: [parkingType(20)] },
          { floorId: 42, floorName: '-02', types: [parkingType(21)] },
          { floorId: 43, floorName: '-03', types: [parkingType(25)] },
          { floorId: 44, floorName: '0', types: [{ id: 31, name: 'Workstation', count: 5 }] },
        ],
      },
      centerRules: { 20: data.centerRules ?? [{ type: 'MaxLeadTime', valueMinutes: 8640, roomTypeId: 30 }] },
      searchable: [{ id: 99, name: 'Desk 12' }, { id: 98, name: 'Desk 13' }],
    },
  });
  return office;
}

const HAPPY = ['madrid', '1', '', '1', '2 3 1', '1,2', '4,85', '2.2', 'Mon, wed', '08:45', '16:00', 'desk 12', '1'];

/** @param {string[]} answers @param {Record<string, any>} [data] */
async function run(answers, data) {
  const office = build(data);
  const prompter = createScriptedPrompter(answers);
  const logger = createMemoryLogger();
  const config = await setupWizard({ directory: office.directory, gateway: office.gateway, prompter, logger }, connection);
  return { config, asked: prompter.asked, lines: logger.lines };
}

const expected = makeConfig({
  parking: { centerId: 20, roomTypeId: 30, floorIds: [42, 43, 41], leadMinutes: 8640, sizeLabels: ['Large', 'Medium'], skipIfDescription: true, minLengthM: 4.85, minWidthM: 2.2 },
  desk: { roomId: 99, name: 'Desk 12' },
});

describe('setupWizard', () => {
  it('builds the whole configuration from the answers', async () => {
    const { config, asked, lines } = await run(HAPPY);
    expect(config).toEqual(expected);
    expect(lines).toEqual([
      'Signed in as Sam Doe',
      '  1) Madrid HQ (MAD1)',
      '  1) Parking Space (66 rooms)',
      '  2) Workstation (5 rooms)',
      '  1) -01 (20 rooms)',
      '  2) -02 (21 rooms)',
      '  3) -03 (25 rooms)',
      'Bookings open 8640 minutes in advance',
      '  1) Large (2 rooms)',
      '  2) Medium (1 rooms)',
      '  3) Small (1 rooms)',
      '  1) Desk 12',
    ]);
    expect(asked).toEqual([
      'Search your building (name or code)',
      'Which building?',
      'Time zone',
      'Which room type is a parking space?',
      'Floors to use, in order of preference',
      'Sizes that fit your car, in order of preference (blank for any)',
      'Minimum length in metres (blank for none)',
      'Minimum width in metres (blank for none)',
      'Days you go to the office (e.g. mon,wed)',
      'Start time (HH:MM)',
      'End time (HH:MM)',
      'Fixed desk to book as well? Type part of its name (blank for none)',
      'Which desk?',
    ]);
  });

  it('asks for the minutes when no rule applies', async () => {
    const answers = [...HAPPY];
    answers.splice(5, 0, 'abc', '0', '1.5', '-3', '1440');
    const { config, asked } = await run(answers, { centerRules: [] });
    expect(config).toEqual({ ...expected, parking: { ...expected.parking, leadMinutes: 1440 } });
    expect(asked.filter((q) => q === 'How many minutes in advance can a space be booked?')).toHaveLength(5);
  });

  it('asks which reservation center when there are several', async () => {
    const centers = [PARKING_CENTER, { id: 22, name: 'Annex', module: 'reservation', timeZone: null }];
    const answers = [...HAPPY];
    answers.splice(2, 0, '1');
    const { config, asked } = await run(answers, { centers });
    expect(config).toEqual(expected);
    expect(asked).toContain('Which reservation center?');
  });

  it('falls back to UTC when the center has no time zone, and re-asks an invalid one', async () => {
    const centers = [{ ...PARKING_CENTER, timeZone: null }];
    const answers = [...HAPPY];
    answers[2] = 'Mars/Base';
    answers.splice(3, 0, '');
    const { config, asked } = await run(answers, { centers });
    expect(config.timeZone).toBe('UTC');
    expect(asked.filter((q) => q === 'Time zone')).toHaveLength(2);
  });

  it('accepts a typed time zone', async () => {
    const answers = [...HAPPY];
    answers[2] = 'Europe/Lisbon';
    expect((await run(answers)).config.timeZone).toBe('Europe/Lisbon');
  });

  it('refuses a building without a reservation center', async () => {
    await expect(run(HAPPY.slice(0, 2), { centers: [MAINTENANCE_CENTER] })).rejects.toThrow('This building has no reservation center');
  });

  it('refuses a building without room types', async () => {
    await expect(run(HAPPY.slice(0, 3), { floorTypes: [] })).rejects.toThrow('This building has no room types');
  });

  it('stores null when no desk is wanted', async () => {
    const answers = [...HAPPY.slice(0, 11), ''];
    expect((await run(answers)).config.desk).toBeNull();
  });

  it('asks again when no desk matches', async () => {
    const answers = [...HAPPY.slice(0, 11), 'zzz', 'desk 13', '1'];
    const { config, lines } = await run(answers);
    expect(config.desk).toEqual({ roomId: 98, name: 'Desk 13' });
    expect(lines).toContain('No room matches "zzz"');
  });

  it('stores null minima when left blank and no sizes when any fits', async () => {
    const answers = [...HAPPY];
    answers.splice(5, 3, '', '', '');
    const { config } = await run(answers);
    expect(config.parking).toEqual({ ...expected.parking, sizeLabels: [], minLengthM: null, minWidthM: null });
  });

  it('re-asks when no floor is chosen', async () => {
    const answers = [...HAPPY];
    answers.splice(4, 0, '', '4');
    const { config, asked } = await run(answers);
    expect(config).toEqual(expected);
    expect(asked.filter((q) => q.startsWith('Floors to use'))).toHaveLength(3);
  });

  it('re-asks invalid minima', async () => {
    const answers = [...HAPPY];
    answers.splice(6, 2, 'wide', '0', '-1', 'Infinity', '4,85', '1,x', '2.2');
    const { config, asked } = await run(answers);
    expect(config).toEqual(expected);
    expect(asked.filter((q) => q.startsWith('Minimum length'))).toHaveLength(5);
    expect(asked.filter((q) => q.startsWith('Minimum width'))).toHaveLength(2);
  });

  it('skips the size question when the spaces have no labels', async () => {
    const answers = [...HAPPY];
    answers.splice(5, 1);
    const { config, asked, lines } = await run(answers, { rooms: [room(1, 41, ''), room(2, 42, ''), room(3, 43, '')] });
    expect(config.parking.sizeLabels).toEqual([]);
    expect(asked.some((q) => q.startsWith('Sizes that fit'))).toBe(false);
    expect(lines).toContain('These spaces have no size labels; any space will do');
  });

  it('asks again after a wrong option number', async () => {
    const answers = [...HAPPY];
    answers.splice(1, 1, '9', '0', 'x', '1');
    const { config, asked } = await run(answers);
    expect(config).toEqual(expected);
    expect(asked.filter((q) => q === 'Which building?')).toHaveLength(4);
  });

  it('asks the start and end again when start is not before end', async () => {
    const answers = [...HAPPY];
    answers.splice(9, 2, '16:00', '16:00', '08:45', '16:00');
    const { config, asked, lines } = await run(answers);
    expect(config).toEqual(expected);
    expect(asked.filter((q) => q === 'Start time (HH:MM)')).toHaveLength(2);
    expect(asked.filter((q) => q === 'End time (HH:MM)')).toHaveLength(2);
    expect(lines).toContain('The start time must be earlier than the end time');
  });

  it.each([['8:45'], ['24:00'], ['08:60'], ['x08:45'], ['08:45pm']])('rejects the time %s', async (bad) => {
    const answers = [...HAPPY];
    answers.splice(9, 0, bad);
    const { config, asked } = await run(answers);
    expect(config).toEqual(expected);
    expect(asked.filter((q) => q === 'Start time (HH:MM)')).toHaveLength(2);
  });

  it('re-asks an invalid end time on its own', async () => {
    const answers = [...HAPPY];
    answers.splice(10, 1, 'late', '16:00');
    const { config, asked } = await run(answers);
    expect(config).toEqual(expected);
    expect(asked.filter((q) => q === 'Start time (HH:MM)')).toHaveLength(1);
    expect(asked.filter((q) => q === 'End time (HH:MM)')).toHaveLength(2);
  });

  it.each([
    ['mon,wed', [1, 3]],
    ['WED MON', [1, 3]],
    ['sun, sat', [0, 6]],
    ['5 mon 5', [1, 5]],
    ['tue thu fri', [2, 4, 5]],
  ])('reads the weekdays %s', async (typed, days) => {
    const answers = [...HAPPY];
    answers[8] = typed;
    expect((await run(answers)).config.weekdays).toEqual(days);
  });

  it.each([[''], ['funday'], ['mon,xyz'], ['7'], ['10'], ['mon,']])('re-asks the weekdays %j', async (bad) => {
    const answers = [...HAPPY];
    answers.splice(8, 0, bad);
    const { config, asked } = await run(answers);
    expect(config).toEqual(expected);
    expect(asked.filter((q) => q.startsWith('Days you go'))).toHaveLength(2);
  });

  it('re-asks when the building search finds nothing', async () => {
    const answers = ['nowhere', '', ...HAPPY];
    const { config, lines, asked } = await run(answers);
    expect(config).toEqual(expected);
    expect(asked.slice(0, 3)).toEqual(Array(3).fill('Search your building (name or code)'));
    expect(lines).toContain('No building matches "nowhere"');
  });

  it('searches by code, ignoring case', async () => {
    const answers = [...HAPPY];
    answers[0] = 'mad1';
    expect((await run(answers)).config).toEqual(expected);
  });

  it('asks to be more specific when more than 20 buildings match', async () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ id: i === 0 ? 10 : 100 + i, code: `T${i}`, name: `Tower ${i}` }));
    const answers = ['tower', 'tower 0', '1', ...HAPPY.slice(2)];
    const { config, lines } = await run(answers, { buildings: many });
    expect(config).toEqual(expected);
    expect(lines).toContain('Too many matches, be more specific');
  });

  it('lists exactly 20 matches', async () => {
    const twenty = Array.from({ length: 20 }, (_, i) => ({ id: i === 0 ? 10 : 100 + i, code: `T${i}`, name: `Tower ${i}` }));
    const answers = [...HAPPY];
    answers[0] = 'tower';
    const { config, lines } = await run(answers, { buildings: twenty });
    expect(config).toEqual(expected);
    expect(lines).not.toContain('Too many matches, be more specific');
  });
});

describe('askConnection', () => {
  /** @param {string[]} answers */
  async function connect(answers) {
    const prompter = createScriptedPrompter(answers);
    const result = await askConnection({ prompter, logger: createMemoryLogger() });
    return { result, asked: prompter.asked };
  }

  it.each([
    ['acme', 'https://acme.iofficeconnect.com'],
    ['ACME-2', 'https://acme-2.iofficeconnect.com'],
    ['https://acme.example.com', 'https://acme.example.com'],
  ])('expands the address %s', async (typed, baseUrl) => {
    const { result } = await connect([typed, '1', '', '']);
    expect(result.baseUrl).toBe(baseUrl);
  });

  it.each([['http://acme.example.com'], ['not a url'], ['']])('re-asks the address %j', async (bad) => {
    const { result, asked } = await connect([bad, 'acme', '1', '', '']);
    expect(result.baseUrl).toBe('https://acme.iofficeconnect.com');
    expect(asked.filter((q) => q.startsWith('iOffice address'))).toHaveLength(2);
  });

  it('does not ask for an e-mail with manual sign-in', async () => {
    const { result, asked } = await connect(['acme', '1', '', '']);
    expect(result).toEqual(connection);
    expect(asked).not.toContain('Work e-mail');
  });

  it('asks for the e-mail with Okta push and re-asks one without @', async () => {
    const { result, asked } = await connect(['acme', '2', 'sam', 'sam@acme.com', '', '']);
    expect(result.login).toEqual({ mode: 'okta-push', email: 'sam@acme.com' });
    expect(asked.filter((q) => q === 'Work e-mail')).toHaveLength(2);
  });

  it('reads the CA file and the SPKI hashes', async () => {
    const a = `${'A'.repeat(43)}=`;
    const b = `${'b/+'.repeat(14)}b=`;
    const { result } = await connect(['acme', '1', '/etc/ca.pem', `${a}, ${b}`]);
    expect(result.tls).toEqual({ extraCaFile: '/etc/ca.pem', spkiAllowlist: [a, b] });
  });

  it('rejects a hash with extra characters', async () => {
    const a = `${'A'.repeat(43)}=`;
    const { result } = await connect(['acme', '1', '', `x${a}`, `${a}x`, `${a},`, a]);
    expect(result.tls.spkiAllowlist).toEqual([a]);
  });

  it('asks the questions in order and lists the sign-in options', async () => {
    const prompter = createScriptedPrompter(['acme', '1', '', '']);
    const logger = createMemoryLogger();
    await askConnection({ prompter, logger });
    expect(prompter.asked).toEqual([
      'iOffice address (e.g. acme or https://acme.iofficeconnect.com)',
      'How do you sign in?',
      'Extra CA certificate file for TLS inspection (blank for none)',
      'Browser SPKI hashes to trust, comma-separated (blank for none)',
    ]);
    expect(logger.lines).toEqual(['  1) In a browser window (any identity provider)', '  2) Okta Verify push, no browser window']);
  });

  it('re-asks an invalid SPKI hash', async () => {
    const a = `${'A'.repeat(43)}=`;
    const { result, asked } = await connect(['acme', '1', '', `${a},short`, a]);
    expect(result.tls.spkiAllowlist).toEqual([a]);
    expect(asked.filter((q) => q.startsWith('Browser SPKI'))).toHaveLength(2);
  });
});
