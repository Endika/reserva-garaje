import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'

const COMMAND_TIMEOUT_MS = 15000

/**
 * @param {{mode:'auto'|'none', platform:string, isWsl:boolean, hasCommand:(name:string)=>boolean}} environment
 * @returns {'wsl-toast'|'notify-send'|'osascript'|'none'}
 */
export function notifierKind({ mode, platform, isWsl, hasCommand }) {
  if (mode === 'none') return 'none'
  if (isWsl && hasCommand('powershell.exe')) return 'wsl-toast'
  if (platform === 'linux' && hasCommand('notify-send')) return 'notify-send'
  if (platform === 'darwin') return 'osascript'
  return 'none'
}

/**
 * @param {Record<string,string|undefined>} env
 * @param {'auto'|'none'} mode
 */
export function detectEnvironment(env, mode) {
  // Stryker disable next-line ArrayDeclaration: a directory that does not exist finds nothing, like no directory at all
  const dirs = env.PATH === undefined ? [] : env.PATH.split(delimiter)
  /** @param {string} name */
  const hasCommand = (name) =>
    dirs.some((dir) => {
      // prettier-ignore
      try {
        const file = join(dir, name)
        accessSync(file, constants.X_OK)
        return statSync(file).isFile()
      }
      // Stryker disable next-line BlockStatement: undefined and false are equally falsy for some()
      catch {
        return false
      }
    })
  return { mode, platform: process.platform, isWsl: Boolean(env.WSL_DISTRO_NAME), hasCommand }
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {number} [timeoutMs]
 * @returns {Promise<void>}
 */
export function runCommandLine(command, args, timeoutMs = COMMAND_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: timeoutMs }, (error) => (error ? reject(error) : resolve()))
  })
}

/** @param {string} text */
const base64 = (text) => Buffer.from(text).toString('base64')

/**
 * PowerShell -Command takes no safe positional arguments, so the text travels as base64 only.
 * @param {string} title
 * @param {string} message
 */
function toastScript(title, message) {
  const decode = (/** @type {string} */ text) =>
    `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${base64(text)}'))`
  return [
    '[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]',
    '$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)',
    '$text = $xml.GetElementsByTagName("text")',
    `[void]$text.Item(0).AppendChild($xml.CreateTextNode(${decode(title)}))`,
    `[void]$text.Item(1).AppendChild($xml.CreateTextNode(${decode(message)}))`,
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($xml))",
  ].join('\n')
}

/**
 * @param {'wsl-toast'|'notify-send'|'osascript'|'none'} kind
 * @param {{run?: (command:string, args:string[]) => Promise<void>}} [options]
 * @returns {import('../application/ports.js').Notifier}
 */
export function createNotifier(kind, { run = runCommandLine } = {}) {
  if (kind === 'none') return { notify: async () => {} }
  /** @type {Record<'wsl-toast'|'notify-send'|'osascript', (title:string, message:string) => [string, string[]]>} */
  const builders = {
    'notify-send': (title, message) => ['notify-send', ['--', title, message]],
    osascript: (title, message) => [
      'osascript',
      [
        '-e',
        'on run argv',
        '-e',
        'display notification (item 2 of argv) with title (item 1 of argv)',
        '-e',
        'end run',
        title,
        message,
      ],
    ],
    'wsl-toast': (title, message) => [
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', toastScript(title, message)],
    ],
  }
  return {
    async notify(title, message) {
      const [command, args] = builders[kind](title, message)
      try {
        await run(command, args)
      } catch {
        // A failed notification must never break a booking.
      }
    },
  }
}
