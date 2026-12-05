import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  createNotifier,
  detectEnvironment,
  notifierKind,
  runCommandLine,
} from '../../src/infrastructure/notifiers.js'

const has = (/** @type {string[]} */ names) => (/** @type {string} */ name) => names.includes(name)

describe('notifierKind', () => {
  it.each([
    {
      mode: 'none',
      platform: 'linux',
      isWsl: true,
      commands: ['powershell.exe', 'notify-send'],
      kind: 'none',
    },
    {
      mode: 'auto',
      platform: 'linux',
      isWsl: true,
      commands: ['powershell.exe', 'notify-send'],
      kind: 'wsl-toast',
    },
    {
      mode: 'auto',
      platform: 'linux',
      isWsl: true,
      commands: ['notify-send'],
      kind: 'notify-send',
    },
    {
      mode: 'auto',
      platform: 'linux',
      isWsl: false,
      commands: ['powershell.exe', 'notify-send'],
      kind: 'notify-send',
    },
    { mode: 'auto', platform: 'darwin', isWsl: false, commands: [], kind: 'osascript' },
    { mode: 'auto', platform: 'linux', isWsl: false, commands: [], kind: 'none' },
    { mode: 'auto', platform: 'win32', isWsl: false, commands: ['notify-send'], kind: 'none' },
  ])('$mode $platform wsl=$isWsl [$commands] -> $kind', ({ commands, kind, ...environment }) => {
    expect(
      notifierKind({
        ...environment,
        mode: /** @type {'auto'|'none'} */ (environment.mode),
        hasCommand: has(commands),
      }),
    ).toBe(kind)
  })
})

function recording() {
  /** @type {{command:string,args:string[]}[]} */
  const calls = []
  return {
    calls,
    run: async (/** @type {string} */ command, /** @type {string[]} */ args) =>
      void calls.push({ command, args }),
  }
}

const TITLE = `-it's "t" \`x\` $(x); end`
const MESSAGE = `-it's "m" \`y\` $(y); end`

describe('createNotifier', () => {
  it('notify-send receives title and message as separate arguments after --', async () => {
    const r = recording()
    await createNotifier('notify-send', r).notify(TITLE, MESSAGE)
    expect(r.calls).toEqual([{ command: 'notify-send', args: ['--', TITLE, MESSAGE] }])
  })

  it('osascript receives title and message as script arguments', async () => {
    const r = recording()
    await createNotifier('osascript', r).notify(TITLE, MESSAGE)
    expect(r.calls).toEqual([
      {
        command: 'osascript',
        args: [
          '-e',
          'on run argv',
          '-e',
          'display notification (item 2 of argv) with title (item 1 of argv)',
          '-e',
          'end run',
          TITLE,
          MESSAGE,
        ],
      },
    ])
  })

  it('wsl-toast embeds title and message only as base64', async () => {
    const r = recording()
    await createNotifier('wsl-toast', r).notify(TITLE, MESSAGE)
    expect(r.calls).toHaveLength(1)
    const { command, args } = r.calls[0]
    expect(command).toBe('powershell.exe')
    expect(args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-Command'])
    expect(args).toHaveLength(4)
    const script = args[3]
    for (const raw of [TITLE, MESSAGE, "it's", '$(x)']) expect(script).not.toContain(raw)
    const b64 = (/** @type {string} */ text) => Buffer.from(text, 'utf8').toString('base64')
    const decode = (/** @type {string} */ text) =>
      `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(text)}'))`
    expect(script).toBe(
      [
        '[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]',
        '$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)',
        '$text = $xml.GetElementsByTagName("text")',
        `[void]$text.Item(0).AppendChild($xml.CreateTextNode(${decode(TITLE)}))`,
        `[void]$text.Item(1).AppendChild($xml.CreateTextNode(${decode(MESSAGE)}))`,
        "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($xml))",
      ].join('\n'),
    )
    const literals = [...script.matchAll(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/g)].map((m) =>
      Buffer.from(m[1], 'base64').toString('utf8'),
    )
    expect(literals).toEqual([TITLE, MESSAGE])
  })

  it('none runs nothing', async () => {
    const r = recording()
    await createNotifier('none', r).notify('a', 'b')
    expect(r.calls).toEqual([])
  })

  it.each(['notify-send', 'osascript', 'wsl-toast'])(
    '%s never rejects when the command fails',
    async (kind) => {
      const notifier = createNotifier(/** @type {'notify-send'|'osascript'|'wsl-toast'} */ (kind), {
        run: async () => Promise.reject(new Error('no display')),
      })
      await expect(notifier.notify('a', 'b')).resolves.toBeUndefined()
    },
  )
})

describe('detectEnvironment and runCommandLine', () => {
  const dir = mkdtempSync(join(tmpdir(), 'garaje-path-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'tool'), '#!/bin/sh\n')
  chmodSync(join(dir, 'tool'), 0o755)
  writeFileSync(join(dir, 'plain'), 'x')
  chmodSync(join(dir, 'plain'), 0o644)

  it('finds executable files on PATH only', () => {
    const environment = detectEnvironment(
      { PATH: `/nonexistent${delimiter}${dir}`, WSL_DISTRO_NAME: 'Ubuntu' },
      'auto',
    )
    expect(environment.mode).toBe('auto')
    expect(environment.platform).toBe(process.platform)
    expect(environment.isWsl).toBe(true)
    expect(environment.hasCommand('tool')).toBe(true)
    expect(environment.hasCommand('plain')).toBe(false)
    expect(environment.hasCommand('missing')).toBe(false)
  })

  it('is not WSL without the distro variable and copes with no PATH', () => {
    const environment = detectEnvironment({}, 'none')
    expect(environment.isWsl).toBe(false)
    expect(environment.hasCommand('tool')).toBe(false)
  })

  it('does not treat a directory as a command', () => {
    expect(
      detectEnvironment({ PATH: join(dir, '..') }, 'auto').hasCommand(dir.split('/').pop() ?? ''),
    ).toBe(false)
  })

  it('runs a command without a shell and rejects on failure', async () => {
    await expect(
      runCommandLine(process.execPath, ['-e', 'process.exit(0)']),
    ).resolves.toBeUndefined()
    await expect(runCommandLine(process.execPath, ['-e', 'process.exit(3)'])).rejects.toThrow()
    await expect(
      runCommandLine(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], 100),
    ).rejects.toThrow()
    await expect(
      runCommandLine(process.execPath, [
        '-e',
        'process.exit(process.argv[1] === "$(x);y" ? 0 : 5)',
        '$(x);y',
      ]),
    ).resolves.toBeUndefined()
  })
})
