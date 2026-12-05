import { describe, expect, it } from 'vitest'
import { askConnection } from '../../src/application/setupWizard.js'
import { createMemoryLogger, createScriptedPrompter } from '../support/fakes.js'
import {
  connection,
  expected,
  HAPPY,
  MAINTENANCE_CENTER,
  PARKING_CENTER,
  room,
  runWizard as run,
} from '../support/wizard.js'

describe('setupWizard', () => {
  it('builds the whole configuration from the answers', async () => {
    const { config, asked, lines } = await run(HAPPY)
    expect(config).toEqual(expected)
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
    ])
    expect(asked).toEqual([
      'Search your building (name or code)',
      'Which building?',
      'Time zone [Europe/Madrid]',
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
    ])
  })

  it('asks for the minutes when no rule applies', async () => {
    const answers = [...HAPPY]
    answers.splice(5, 0, 'abc', '0', '1.5', '-3', '1440')
    const { config, asked } = await run(answers, { centerRules: {} })
    expect(config).toEqual({ ...expected, parking: { ...expected.parking, leadMinutes: 1440 } })
    expect(
      asked.filter((q) => q === 'How many minutes in advance can a space be booked?'),
    ).toHaveLength(5)
  })

  it('uses the reservation center that was chosen, and offers its time zone', async () => {
    const centers = [
      PARKING_CENTER,
      { id: 22, name: 'Annex', module: 'reservation', timeZone: 'Europe/Lisbon' },
    ]
    const answers = [...HAPPY]
    answers.splice(2, 0, '2')
    const { config, asked } = await run(answers, {
      centers,
      centerRules: { 22: [{ type: 'MaxLeadTime', valueMinutes: 7000, roomTypeId: 30 }] },
    })
    expect(config).toEqual({
      ...expected,
      timeZone: 'Europe/Lisbon',
      parking: { ...expected.parking, centerId: 22, leadMinutes: 7000 },
    })
    expect(asked).toContain('Which reservation center?')
    expect(asked).toContain('Time zone [Europe/Lisbon]')
  })

  it('does not offer an invalid time zone from the server as the default', async () => {
    const answers = [...HAPPY]
    answers[2] = ''
    const { config, asked } = await run(answers, {
      centers: [{ ...PARKING_CENTER, timeZone: 'Mars/Base' }],
    })
    expect(config.timeZone).toBe('UTC')
    expect(asked).toContain('Time zone [UTC]')
  })

  it('uses the room type rule when the center has none, without asking', async () => {
    const { config, asked } = await run(HAPPY, {
      centerRules: {},
      typeRules: { 30: [{ type: 'MaxLeadTime', valueMinutes: 5000 }] },
    })
    expect(config.parking.leadMinutes).toBe(5000)
    expect(asked).not.toContain('How many minutes in advance can a space be booked?')
  })

  it('prefers the center rule over the room type rule', async () => {
    const { config } = await run(HAPPY, {
      typeRules: { 30: [{ type: 'MaxLeadTime', valueMinutes: 5000 }] },
    })
    expect(config.parking.leadMinutes).toBe(8640)
  })

  it('asks when the only rule is scoped to one room', async () => {
    const answers = [...HAPPY]
    answers.splice(5, 0, '1440')
    const { config, asked } = await run(answers, {
      centerRules: { 20: [{ type: 'MaxLeadTime', valueMinutes: 60, roomTypeId: 30, roomId: 5 }] },
    })
    expect(config.parking.leadMinutes).toBe(1440)
    expect(asked).toContain('How many minutes in advance can a space be booked?')
  })

  it('keeps the sizes in the order typed', async () => {
    const answers = [...HAPPY]
    answers[5] = '2,1'
    expect((await run(answers)).config.parking.sizeLabels).toEqual(['Medium', 'Large'])
  })

  it('books the desk that was chosen among several matches', async () => {
    const answers = [...HAPPY]
    answers[11] = 'desk'
    answers[12] = '2'
    expect((await run(answers)).config.desk).toEqual({ roomId: 98, name: 'Desk 13' })
  })

  it('prints server text without control characters but stores it untouched', async () => {
    const answers = [...HAPPY]
    answers[11] = 'desk'
    answers[12] = '1'
    const name = 'Bad\ndesk\u001b]0;x\u0007\u009b'
    const { config, lines } = await run(answers, {
      user: { id: 7, name: 'Sam\nDoe\u001b]0;x\u0007' },
      searchable: [{ id: 5, name }],
    })
    expect(config.desk).toEqual({ roomId: 5, name })
    expect(lines).toContain('Signed in as SamDoe]0;x')
    expect(lines).toContain('  1) Baddesk]0;x')
  })

  it('searches buildings that came without a code', async () => {
    const buildings = [
      { id: 10, code: '', name: 'Madrid HQ' },
      { id: 11, code: '', name: 'Barcelona' },
    ]
    const { config, lines } = await run(HAPPY, { buildings })
    expect(config).toEqual(expected)
    expect(lines).toContain('  1) Madrid HQ')
  })

  it('echoes an unmatched search as typed', async () => {
    const { lines } = await run(['NoWhere', ...HAPPY])
    expect(lines).toContain('No building matches "NoWhere"')
  })

  it.each([['0x2'], ['1e1'], ['+1'], ['1.0'], ['1e21'], [' 0 ']])(
    'rejects %j as an option number',
    async (bad) => {
      const answers = [...HAPPY]
      answers.splice(1, 0, bad)
      const { config, asked } = await run(answers)
      expect(config).toEqual(expected)
      expect(asked.filter((q) => q === 'Which building?')).toHaveLength(2)
    },
  )

  it.each([['0x2'], ['1e1'], ['+1'], ['1e21'], ['.5'], ['4.'], ['4.5.5']])(
    'rejects %j as a length',
    async (bad) => {
      const answers = [...HAPPY]
      answers.splice(6, 0, bad)
      const { config, asked } = await run(answers)
      expect(config).toEqual(expected)
      expect(asked.filter((q) => q.startsWith('Minimum length'))).toHaveLength(2)
    },
  )

  it.each([['0x2'], ['1e1'], ['+1'], ['1.0'], ['1e21']])(
    'rejects %j as lead minutes',
    async (bad) => {
      const answers = [...HAPPY]
      answers.splice(5, 0, bad, '1440')
      const { config, asked } = await run(answers, { centerRules: {} })
      expect(config.parking.leadMinutes).toBe(1440)
      expect(asked.filter((q) => q.startsWith('How many minutes'))).toHaveLength(2)
    },
  )

  it('falls back to UTC when the center has no time zone, and re-asks an invalid one', async () => {
    const centers = [{ ...PARKING_CENTER, timeZone: null }]
    const answers = [...HAPPY]
    answers[2] = 'Mars/Base'
    answers.splice(3, 0, '')
    const { config, asked } = await run(answers, { centers })
    expect(config.timeZone).toBe('UTC')
    expect(asked.filter((q) => q.startsWith('Time zone'))).toHaveLength(2)
  })

  it('accepts a typed time zone', async () => {
    const answers = [...HAPPY]
    answers[2] = 'Europe/Lisbon'
    expect((await run(answers)).config.timeZone).toBe('Europe/Lisbon')
  })

  it('refuses a building without a reservation center', async () => {
    await expect(run(HAPPY.slice(0, 2), { centers: [MAINTENANCE_CENTER] })).rejects.toThrow(
      'This building has no reservation center',
    )
  })

  it('refuses a building without room types', async () => {
    await expect(run(HAPPY.slice(0, 3), { floorTypes: [] })).rejects.toThrow(
      'This building has no room types',
    )
  })

  it('stores null when no desk is wanted', async () => {
    const answers = [...HAPPY.slice(0, 11), '']
    expect((await run(answers)).config.desk).toBeNull()
  })

  it('asks again when no desk matches', async () => {
    const answers = [...HAPPY.slice(0, 11), 'zzz', 'desk 13', '1']
    const { config, lines } = await run(answers)
    expect(config.desk).toEqual({ roomId: 98, name: 'Desk 13' })
    expect(lines).toContain('No room matches "zzz"')
  })

  it('stores null minima when left blank and no sizes when any fits', async () => {
    const answers = [...HAPPY]
    answers.splice(5, 3, '', '', '')
    const { config } = await run(answers)
    expect(config.parking).toEqual({
      ...expected.parking,
      sizeLabels: [],
      minLengthM: null,
      minWidthM: null,
    })
  })

  it('accepts whole-number and two-digit minima', async () => {
    const answers = [...HAPPY]
    answers.splice(6, 2, '12', '3')
    const { config } = await run(answers)
    expect(config.parking).toMatchObject({ minLengthM: 12, minWidthM: 3 })
  })

  it('re-asks when no floor is chosen', async () => {
    const answers = [...HAPPY]
    answers.splice(4, 0, '', '4')
    const { config, asked } = await run(answers)
    expect(config).toEqual(expected)
    expect(asked.filter((q) => q.startsWith('Floors to use'))).toHaveLength(3)
  })

  it('re-asks invalid minima', async () => {
    const answers = [...HAPPY]
    answers.splice(6, 2, 'wide', '0', '-1', 'Infinity', '4,85', '1,x', '2.2')
    const { config, asked } = await run(answers)
    expect(config).toEqual(expected)
    expect(asked.filter((q) => q.startsWith('Minimum length'))).toHaveLength(5)
    expect(asked.filter((q) => q.startsWith('Minimum width'))).toHaveLength(2)
  })

  it('skips the size question when the spaces have no labels', async () => {
    const answers = [...HAPPY]
    answers.splice(5, 1)
    const { config, asked, lines } = await run(answers, {
      rooms: [room(1, 41, ''), room(2, 42, ''), room(3, 43, '')],
    })
    expect(config.parking.sizeLabels).toEqual([])
    expect(asked.some((q) => q.startsWith('Sizes that fit'))).toBe(false)
    expect(lines).toContain('These spaces have no size labels; any space will do')
  })

  it('asks again after a wrong option number', async () => {
    const answers = [...HAPPY]
    answers.splice(1, 1, '9', '0', 'x', '1')
    const { config, asked } = await run(answers)
    expect(config).toEqual(expected)
    expect(asked.filter((q) => q === 'Which building?')).toHaveLength(4)
  })

  it('asks the start and end again when start is not before end', async () => {
    const answers = [...HAPPY]
    answers.splice(9, 2, '16:00', '16:00', '08:45', '16:00')
    const { config, asked, lines } = await run(answers)
    expect(config).toEqual(expected)
    expect(asked.filter((q) => q === 'Start time (HH:MM)')).toHaveLength(2)
    expect(asked.filter((q) => q === 'End time (HH:MM)')).toHaveLength(2)
    expect(lines).toContain('The start time must be earlier than the end time')
  })

  it.each([['8:45'], ['24:00'], ['08:60'], ['x08:45'], ['08:45pm']])(
    'rejects the time %s',
    async (bad) => {
      const answers = [...HAPPY]
      answers.splice(9, 0, bad)
      const { config, asked } = await run(answers)
      expect(config).toEqual(expected)
      expect(asked.filter((q) => q === 'Start time (HH:MM)')).toHaveLength(2)
    },
  )

  it('re-asks an invalid end time on its own', async () => {
    const answers = [...HAPPY]
    answers.splice(10, 1, 'late', '16:00')
    const { config, asked } = await run(answers)
    expect(config).toEqual(expected)
    expect(asked.filter((q) => q === 'Start time (HH:MM)')).toHaveLength(1)
    expect(asked.filter((q) => q === 'End time (HH:MM)')).toHaveLength(2)
  })

  it.each([
    ['mon,wed', [1, 3]],
    ['WED MON', [1, 3]],
    ['sun, sat', [0, 6]],
    ['5 mon 5', [1, 5]],
    ['tue thu fri', [2, 4, 5]],
  ])('reads the weekdays %s', async (typed, days) => {
    const answers = [...HAPPY]
    answers[8] = typed
    expect((await run(answers)).config.weekdays).toEqual(days)
  })

  it.each([[''], ['funday'], ['mon,xyz'], ['7'], ['10'], ['mon,']])(
    're-asks the weekdays %j',
    async (bad) => {
      const answers = [...HAPPY]
      answers.splice(8, 0, bad)
      const { config, asked } = await run(answers)
      expect(config).toEqual(expected)
      expect(asked.filter((q) => q.startsWith('Days you go'))).toHaveLength(2)
    },
  )

  it('re-asks when the building search finds nothing', async () => {
    const answers = ['nowhere', '', ...HAPPY]
    const { config, lines, asked } = await run(answers)
    expect(config).toEqual(expected)
    expect(asked.slice(0, 3)).toEqual(Array(3).fill('Search your building (name or code)'))
    expect(lines).toContain('No building matches "nowhere"')
  })

  it('searches by code, ignoring case', async () => {
    const answers = [...HAPPY]
    answers[0] = 'mad1'
    expect((await run(answers)).config).toEqual(expected)
  })

  it('asks to be more specific when more than 20 buildings match', async () => {
    const many = Array.from({ length: 21 }, (_, i) => ({
      id: i === 0 ? 10 : 100 + i,
      code: `T${i}`,
      name: `Tower ${i}`,
    }))
    const answers = ['tower', 'tower 0', '1', ...HAPPY.slice(2)]
    const { config, lines } = await run(answers, { buildings: many })
    expect(config).toEqual(expected)
    expect(lines).toContain('Too many matches, be more specific')
  })

  it('lists exactly 20 matches', async () => {
    const twenty = Array.from({ length: 20 }, (_, i) => ({
      id: i === 0 ? 10 : 100 + i,
      code: `T${i}`,
      name: `Tower ${i}`,
    }))
    const answers = [...HAPPY]
    answers[0] = 'tower'
    const { config, lines } = await run(answers, { buildings: twenty })
    expect(config).toEqual(expected)
    expect(lines).not.toContain('Too many matches, be more specific')
  })
})

describe('askConnection', () => {
  /** @param {string[]} answers */
  async function connect(answers) {
    const prompter = createScriptedPrompter(answers)
    const result = await askConnection({ prompter, say: createMemoryLogger().info })
    return { result, asked: prompter.asked }
  }

  it.each([
    ['acme', 'https://acme.iofficeconnect.com'],
    ['ACME-2', 'https://acme-2.iofficeconnect.com'],
    ['https://acme.example.com', 'https://acme.example.com'],
  ])('expands the address %s', async (typed, baseUrl) => {
    const { result } = await connect([typed, '1', '', ''])
    expect(result.baseUrl).toBe(baseUrl)
  })

  it.each([
    ['http://acme.example.com'],
    ['not a url'],
    [''],
    ['-'],
    ['acme-'],
    ['-acme'],
    ['https://u:p@acme.iofficeconnect.com'],
    ['https://acme.example.com/?a=1'],
    ['https://acme.example.com/#x'],
  ])('re-asks the address %j', async (bad) => {
    const { result, asked } = await connect([bad, 'acme', '1', '', ''])
    expect(result.baseUrl).toBe('https://acme.iofficeconnect.com')
    expect(asked.filter((q) => q.startsWith('iOffice address'))).toHaveLength(2)
  })

  it('accepts a one-letter tenant', async () => {
    expect((await connect(['a', '1', '', ''])).result.baseUrl).toBe('https://a.iofficeconnect.com')
  })

  it('returns the address without trailing slashes', async () => {
    const { result } = await connect(['https://acme.example.com/', '1', '', ''])
    expect(result.baseUrl).toBe('https://acme.example.com')
  })

  it('does not ask for an e-mail with manual sign-in', async () => {
    const { result, asked } = await connect(['acme', '1', '', ''])
    expect(result).toEqual(connection)
    expect(asked).not.toContain('Work e-mail')
  })

  it('asks for the e-mail with Okta push and re-asks one without @', async () => {
    const { result, asked } = await connect(['acme', '2', 'sam', 'sam@acme.com', '', ''])
    expect(result.login).toEqual({ mode: 'okta-push', email: 'sam@acme.com' })
    expect(asked.filter((q) => q === 'Work e-mail')).toHaveLength(2)
  })

  it('reads the CA file and the SPKI hashes', async () => {
    const a = `${'A'.repeat(43)}=`
    const b = `${'b/+'.repeat(14)}b=`
    const { result } = await connect(['acme', '1', '/etc/ca.pem', `${a}, ${b}`])
    expect(result.tls).toEqual({ extraCaFile: '/etc/ca.pem', spkiAllowlist: [a, b] })
  })

  it('rejects a hash with extra characters', async () => {
    const a = `${'A'.repeat(43)}=`
    const { result } = await connect(['acme', '1', '', `x${a}`, `${a}x`, `${a},`, a])
    expect(result.tls.spkiAllowlist).toEqual([a])
  })

  it('asks the questions in order and lists the sign-in options', async () => {
    const prompter = createScriptedPrompter(['acme', '1', '', ''])
    const logger = createMemoryLogger()
    await askConnection({ prompter, say: logger.info })
    expect(prompter.asked).toEqual([
      'iOffice address (e.g. acme or https://acme.iofficeconnect.com)',
      'How do you sign in?',
      'Extra CA certificate file for TLS inspection (blank for none)',
      'Browser SPKI hashes to trust, comma-separated (blank for none)',
    ])
    expect(logger.lines).toEqual([
      '  1) In a browser window (any identity provider)',
      '  2) Okta Verify push, no browser window',
    ])
  })

  it('re-asks an invalid SPKI hash', async () => {
    const a = `${'A'.repeat(43)}=`
    const { result, asked } = await connect(['acme', '1', '', `${a},short`, a])
    expect(result.tls.spkiAllowlist).toEqual([a])
    expect(asked.filter((q) => q.startsWith('Browser SPKI'))).toHaveLength(2)
  })
})
