import { existsSync } from 'node:fs'
import { chromium, errors } from 'playwright'
import { NetworkError, SessionExpiredError } from '../application/errors.js'
import { writeFileSecure } from './secureWrite.js'

const IDENTIFIER_FIELD = 'input[name="identifier"], input[name="username"]'
const HEADLESS_WAIT_MS = 60000
const SIGN_IN_WAIT_MS = 240000

/**
 * @param {{
 *   baseUrl:string,
 *   login:{mode:'manual'|'okta-push', email:string|null},
 *   tls:{spkiAllowlist:string[]},
 *   stateFile:string,
 *   logger:import('../application/ports.js').Logger,
 *   notifier:import('../application/ports.js').Notifier,
 * }} options
 * @returns {import('../application/ports.js').SessionProvider}
 */
export function createPlaywrightSession({ baseUrl, login, tls, stateFile, logger, notifier }) {
  const origin = new URL(baseUrl).origin
  /** @param {string} url */
  const onBase = (url) => URL.canParse(url) && new URL(url).origin === origin

  /** @param {import('playwright').Page} page */
  async function oktaPush(page) {
    const user = page.locator(IDENTIFIER_FIELD)
    await user.first().waitFor({ timeout: 45000 })
    await user.first().fill(String(login.email))
    const keep = page.locator('input[name="rememberMe"], input[type="checkbox"]')
    if (await keep.count())
      await keep
        .first()
        .check({ force: true })
        .catch(() => {})
    await page.locator('input[type="submit"], button[type="submit"]').first().click()
    await page.waitForTimeout(3000)
    const body = () => page.innerText('body').catch(() => '')
    if (!/Push notification sent/i.test(await body())) {
      const verify = page.locator(
        '[data-se="authenticator-button"]:has-text("Okta Verify") a, [data-se="okta_verify"] a',
      )
      if (await verify.count()) {
        await verify.first().click()
        await page.waitForTimeout(2000)
      }
      const push = page.locator(
        '[data-se="okta_verify-push"] a, a:has-text("push notification"), button:has-text("push notification")',
      )
      if (await push.count()) await push.first().click()
      await page.waitForTimeout(2500)
    }
    const number = ((await body()).match(/tap (\d+) in Okta Verify/i) || [])[1] ?? null
    logger.info(`Okta push sent. Number to tap: ${number ?? '(none shown; approve on your phone)'}`)
    await notifier.notify(
      'Approve the Okta push',
      number ? `Tap ${number} in Okta Verify` : 'Approve the sign-in on your phone',
    )
    await page.waitForURL((url) => url.href.startsWith(`${baseUrl}/home.i`), {
      timeout: SIGN_IN_WAIT_MS,
    })
  }

  /**
   * @param {{headless:boolean, allowLogin:boolean}} mode
   * @returns {Promise<string|null>} null when a person must sign in through a visible browser
   */
  async function acquire({ headless, allowLogin }) {
    const args = tls.spkiAllowlist.length
      ? [`--ignore-certificate-errors-spki-list=${tls.spkiAllowlist.join(',')}`]
      : []
    const browser = await chromium.launch({ headless, channel: 'chromium', args })
    try {
      const context = await browser.newContext({
        storageState: existsSync(stateFile) ? stateFile : undefined,
        viewport: { width: 1400, height: 900 },
      })
      const page = await context.newPage()
      /** @type {string|null} */
      let token = null
      page.on('request', (request) => {
        const value = request.headers()['x-access-token']
        if (value && onBase(request.url())) token = value
      })
      let reachable = true
      await page.goto(`${baseUrl}/home.i`).catch(() => void (reachable = false))
      let deadline = Date.now() + (headless ? HEADLESS_WAIT_MS : SIGN_IN_WAIT_MS)
      let announced = false
      while (!token && Date.now() < deadline) {
        const onLoginPage =
          !onBase(page.url()) && (await page.locator(IDENTIFIER_FIELD).count()) > 0
        if (onLoginPage) {
          if (!allowLogin) throw new SessionExpiredError('session expired')
          if (login.mode === 'okta-push') {
            await oktaPush(page)
            deadline = Date.now() + HEADLESS_WAIT_MS
          } else if (headless) {
            return null
          } else if (!announced) {
            announced = true
            logger.info('Sign in in the browser window')
            await notifier.notify('Sign in to iOffice', 'Sign in in the browser window')
          }
        }
        await page.waitForTimeout(500)
      }
      if (!token) {
        throw reachable
          ? new SessionExpiredError('session expired (no token obtained)')
          : new NetworkError('could not reach iOffice')
      }
      writeFileSecure(stateFile, JSON.stringify(await context.storageState()))
      return token
    } catch (error) {
      // Playwright's own message can carry identity-provider URLs; none of it may reach the output.
      if (error instanceof errors.TimeoutError)
        throw new SessionExpiredError('sign-in not completed')
      throw error
    } finally {
      await browser.close()
    }
  }

  return {
    async token({ allowLogin }) {
      const quiet = await acquire({ headless: true, allowLogin })
      return quiet ?? /** @type {string} */ (await acquire({ headless: false, allowLogin }))
    },
  }
}
