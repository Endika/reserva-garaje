import { parseBaseUrl, parseConfig, SPKI_HASH } from '../domain/config.js'
import { printable } from '../domain/text.js'
import { askChoice, askText } from './prompts.js'
import {
  askSchedule,
  pickBuilding,
  pickCenter,
  pickDesk,
  pickRoomTypeAndFloors,
  pickSizes,
  resolveLeadMinutes,
} from './setupSteps.js'

const TENANT = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/i

/** @param {string} raw @returns {string|undefined} */
function parseAddress(raw) {
  const url = parseBaseUrl(TENANT.test(raw) ? `https://${raw}.iofficeconnect.com` : raw)
  return url ?? undefined
}

/**
 * @param {import('./prompts.js').Talk} deps
 * @returns {Promise<{baseUrl:string, login:{mode:'manual'|'okta-push', email:string|null}, tls:{extraCaFile:string|null, spkiAllowlist:string[]}}>}
 */
export async function askConnection({ prompter, say }) {
  const baseUrl = String(
    await askText({ prompter }, 'iOffice address (e.g. acme or https://acme.iofficeconnect.com)', {
      parse: parseAddress,
    }),
  )
  const mode = await askChoice({ prompter, say }, 'How do you sign in?', [
    {
      label: 'In a browser window (any identity provider)',
      value: /** @type {'manual'|'okta-push'} */ ('manual'),
    },
    {
      label: 'Okta Verify push, no browser window',
      value: /** @type {'manual'|'okta-push'} */ ('okta-push'),
    },
  ])
  const email =
    mode === 'okta-push'
      ? String(
          await askText({ prompter }, 'Work e-mail', {
            parse: (raw) => (raw.includes('@') ? raw : undefined),
          }),
        )
      : null
  const extraCaFile = /** @type {string|null} */ (
    await askText({ prompter }, 'Extra CA certificate file for TLS inspection (blank for none)', {
      parse: (raw) => (raw === '' ? null : raw),
    })
  )
  const spkiAllowlist = /** @type {string[]} */ (
    await askText({ prompter }, 'Browser SPKI hashes to trust, comma-separated (blank for none)', {
      parse: (raw) => {
        const hashes = raw === '' ? [] : raw.split(/[,\s]+/)
        return hashes.every((h) => SPKI_HASH.test(h)) ? hashes : undefined
      },
    })
  )
  return { baseUrl, login: { mode, email }, tls: { extraCaFile, spkiAllowlist } }
}

/**
 * @param {{
 *   directory: import('./ports.js').DirectoryGateway,
 *   gateway: import('./ports.js').ReservationGateway,
 *   prompter: import('./ports.js').Prompter,
 *   say: (text:string) => void,
 * }} deps
 * @param {Awaited<ReturnType<typeof askConnection>>} connection
 */
export async function setupWizard({ directory, gateway, prompter, say }, connection) {
  const user = await gateway.currentUser()
  say(`Signed in as ${printable(user.name)}`)
  const talk = { prompter, say }
  const buildingId = await pickBuilding({ directory, ...talk })
  const { centerId, timeZone } = await pickCenter({ directory, ...talk }, buildingId)
  const { roomTypeId, floorIds } = await pickRoomTypeAndFloors({ directory, ...talk }, buildingId)
  const leadMinutes = await resolveLeadMinutes({ directory, ...talk }, centerId, roomTypeId)
  const sizes = await pickSizes({ gateway, ...talk }, floorIds, roomTypeId)
  const schedule = await askSchedule(talk)
  const desk = await pickDesk({ directory, ...talk })
  return parseConfig({
    ...connection,
    timeZone,
    ...schedule,
    parking: { centerId, roomTypeId, floorIds, leadMinutes, ...sizes, skipIfDescription: true },
    desk,
  })
}
