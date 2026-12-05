/** @returns {import('../../src/domain/types.js').Config} */
export function makeConfig(
  /** @type {Partial<import('../../src/domain/types.js').Config>} */ overrides = {},
) {
  return {
    baseUrl: 'https://acme.iofficeconnect.com',
    login: { mode: 'manual', email: null },
    tls: { extraCaFile: null, spkiAllowlist: [] },
    timeZone: 'Europe/Madrid',
    weekdays: [1, 3],
    start: '08:45',
    end: '16:00',
    parking: {
      centerId: 20,
      roomTypeId: 30,
      floorIds: [42, 43, 41],
      leadMinutes: 8640,
      sizeLabels: ['Large'],
      skipIfDescription: true,
      minLengthM: null,
      minWidthM: null,
    },
    desk: null,
    notify: 'auto',
    retryWindowSeconds: 90,
    ...overrides,
  }
}
