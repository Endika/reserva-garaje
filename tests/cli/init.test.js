import { describe, expect, it } from 'vitest'
import { ConfigError } from '../../src/domain/config.js'
import { runInit } from '../../src/cli/init.js'
import {
  createMemoryConfigStore,
  createMemoryLogger,
  createScriptedPrompter,
} from '../support/fakes.js'
import { buildOffice, expected, HAPPY, MAINTENANCE_CENTER } from '../support/wizard.js'

const CONNECTION_ANSWERS = ['acme', '1', '', '']
const connection = {
  baseUrl: 'https://acme.iofficeconnect.com',
  login: { mode: 'manual', email: null },
  tls: { extraCaFile: null, spkiAllowlist: [] },
}

/**
 * @param {{answers?: string[], exists?: boolean, env?: Record<string,string>, restartNeeded?: boolean, office?: Record<string, any>}} options
 */
function setup({ answers = [], exists = false, env = {}, restartNeeded = false, office = {} }) {
  const store = createMemoryConfigStore({ exists })
  const prompter = createScriptedPrompter(answers)
  const out = createMemoryLogger()
  const log = createMemoryLogger()
  const fake = buildOffice(office)
  /** @type {unknown[]} */
  const connected = []
  /** @type {unknown[]} */
  const restarted = []
  const run = () =>
    runInit(
      {
        store,
        prompter,
        say: out.info,
        logger: log,
        connect: async (c) => {
          connected.push(c)
          return { directory: fake.directory, gateway: fake.gateway }
        },
        needsRestart: () => restartNeeded,
        restart: (c) => {
          restarted.push(c)
          return 7
        },
      },
      env,
    )
  return { run, store, prompter, log, connected, restarted }
}

describe('runInit', () => {
  it('asks for the connection, runs the wizard, saves the config and points to --status', async () => {
    const s = setup({ answers: [...CONNECTION_ANSWERS, ...HAPPY] })
    expect(await s.run()).toBe(0)
    expect(s.store.saved).toEqual([expected])
    expect(s.connected).toEqual([connection])
    expect(s.log.lines).toEqual([
      'Configuration written to /home/sam/garaje/config.json',
      'Next: garaje --status',
    ])
    expect(s.prompter.asked[0]).toBe(
      'iOffice address (e.g. acme or https://acme.iofficeconnect.com)',
    )
  })

  it.each([['y'], ['Y'], ['yes'], ['YES'], [' Yes ']])(
    'overwrites an existing file after %j',
    async (reply) => {
      const s = setup({ exists: true, answers: [reply, ...CONNECTION_ANSWERS, ...HAPPY] })
      expect(await s.run()).toBe(0)
      expect(s.store.saved).toEqual([expected])
      expect(s.prompter.asked[0]).toBe(
        'A configuration already exists at /home/sam/garaje/config.json. Overwrite it? (y/N)',
      )
    },
  )

  it.each([['n'], ['N'], [''], ['no'], ['yep'], ['ye']])(
    'keeps an existing file after %j and asks nothing else',
    async (reply) => {
      const s = setup({ exists: true, answers: [reply] })
      expect(await s.run()).toBe(1)
      expect(s.store.saved).toEqual([])
      expect(s.connected).toEqual([])
      expect(s.prompter.asked).toHaveLength(1)
      expect(s.log.lines).toEqual(['Nothing written'])
    },
  )

  it('does not ask about overwriting when there is no file', async () => {
    const s = setup({ answers: [...CONNECTION_ANSWERS, ...HAPPY] })
    await s.run()
    expect(s.prompter.asked.some((q) => q.includes('Overwrite'))).toBe(false)
  })

  it('does not ask twice when the restarted child already got the confirmation', async () => {
    const env = {
      GARAJE_INIT_OVERWRITE_CONFIRMED: '1',
      GARAJE_INIT_CONNECTION: JSON.stringify(connection),
    }
    const s = setup({ exists: true, answers: HAPPY, env })
    expect(await s.run()).toBe(0)
    expect(s.prompter.asked.some((q) => q.includes('Overwrite'))).toBe(false)
  })

  it('takes the connection from the environment instead of asking', async () => {
    const s = setup({ answers: HAPPY, env: { GARAJE_INIT_CONNECTION: JSON.stringify(connection) } })
    expect(await s.run()).toBe(0)
    expect(s.prompter.asked[0]).toBe('Search your building (name or code)')
    expect(s.connected).toEqual([connection])
    expect(s.store.saved).toEqual([expected])
  })

  it('normalises the connection before using it', async () => {
    const env = {
      GARAJE_INIT_CONNECTION: JSON.stringify({ baseUrl: 'https://acme.iofficeconnect.com/' }),
    }
    const s = setup({ answers: HAPPY, env })
    await s.run()
    expect(s.connected).toEqual([connection])
  })

  it.each([
    ['not json {secret-token'],
    [JSON.stringify({ baseUrl: 'http://secret-token.example.com' })],
    [JSON.stringify({ baseUrl: 'https://u:secret-token@acme.example.com' })],
    [JSON.stringify({ baseUrl: 'https://acme.example.com', login: { mode: 'okta-push' } })],
    [JSON.stringify(['secret-token'])],
    [
      JSON.stringify({
        baseUrl: 'https://acme.example.com',
        tls: { spkiAllowlist: ['secret-token'] },
      }),
    ],
  ])('rejects an invalid connection in the environment without echoing it', async (value) => {
    const s = setup({ env: { GARAJE_INIT_CONNECTION: value } })
    const error = await s.run().catch((e) => e)
    expect(error).toBeInstanceOf(ConfigError)
    expect(error.message).not.toContain('secret-token')
    expect(s.connected).toEqual([])
    expect(s.prompter.asked).toEqual([])
  })

  it('names the problem when the environment value is not JSON', async () => {
    const s = setup({ env: { GARAJE_INIT_CONNECTION: '{nope' } })
    const error = await s.run().catch((e) => e)
    expect(error.problems).toEqual(['GARAJE_INIT_CONNECTION: not valid JSON'])
  })

  it('hands over to a restart before connecting', async () => {
    const s = setup({ answers: CONNECTION_ANSWERS, restartNeeded: true })
    expect(await s.run()).toBe(7)
    expect(s.restarted).toEqual([connection])
    expect(s.connected).toEqual([])
    expect(s.store.saved).toEqual([])
  })

  it('does not restart when it is not needed', async () => {
    const s = setup({ answers: [...CONNECTION_ANSWERS, ...HAPPY] })
    await s.run()
    expect(s.restarted).toEqual([])
  })

  it('saves nothing when the wizard fails', async () => {
    const s = setup({
      answers: [...CONNECTION_ANSWERS, 'madrid', '1'],
      office: { centers: [MAINTENANCE_CENTER] },
    })
    await expect(s.run()).rejects.toThrow('This building has no reservation center')
    expect(s.store.saved).toEqual([])
    expect(s.log.lines).toEqual([])
  })
})
