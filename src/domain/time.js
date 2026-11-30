const DAY_MS = 86400000;

/**
 * @param {string} date 'YYYY-MM-DD'
 * @param {string} hhmm 'HH:MM'
 * @param {string} timeZone
 * @returns {number} epoch ms of that wall-clock time in the zone
 */
export function zonedMs(date, hhmm, timeZone) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  const target = Date.UTC(y, mo - 1, d, h, mi);
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  let guess = target;
  // Two passes: the offset at the first guess can differ across a DST change.
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(
      formatter.formatToParts(new Date(guess)).map((x) => [x.type, x.value]),
    );
    const asLocal = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
    guess += target - asLocal;
  }
  return guess;
}

/**
 * @param {number} ms
 * @param {string} timeZone
 * @returns {string} 'YYYY-MM-DD' in the zone
 */
export function ymd(ms, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(ms));
}

/**
 * @param {number} ms
 * @param {string} timeZone
 * @returns {string}
 */
export function formatLocal(ms, timeZone) {
  return new Date(ms).toLocaleString('en-GB', {
    timeZone,
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * @param {string} date 'YYYY-MM-DD'
 * @param {import('./types.js').Config} config
 * @returns {{start:number,end:number,opensAt:number}}
 */
export function bookingSlot(date, config) {
  const start = zonedMs(date, config.start, config.timeZone);
  return {
    start,
    end: zonedMs(date, config.end, config.timeZone),
    opensAt: start - config.parking.leadMinutes * 60000,
  };
}

/**
 * @param {number} nowMs
 * @param {import('./types.js').Config} config
 * @param {number} days
 * @returns {string[]} calendar dates from today in the zone that fall on a configured weekday
 */
function candidateDates(nowMs, config, days) {
  const [y, m, d] = ymd(nowMs, config.timeZone).split('-').map(Number);
  const dates = [];
  // Stryker disable next-line EqualityOperator: both horizons already reach past the last date that can qualify
  for (let i = 0; i < days; i++) {
    // Calendar steps from a UTC-noon anchor: adding 24 h to `now` skips a day across a clock change.
    const date = new Date(Date.UTC(y, m - 1, d + i, 12)).toISOString().slice(0, 10);
    // Stryker disable next-line StringLiteral: a bare date parses as UTC midnight, the same weekday
    if (config.weekdays.includes(new Date(date + 'T12:00:00Z').getUTCDay())) {
      dates.push(date);
    }
  }
  return dates;
}

/** @param {import('./types.js').Config} config */
const leadDays = (config) => Math.ceil(config.parking.leadMinutes / 1440);

/**
 * @param {number} nowMs
 * @param {import('./types.js').Config} config
 * @returns {string}
 */
export function nextTargetDate(nowMs, config) {
  const found = candidateDates(nowMs, config, leadDays(config) + 8).find(
    (date) => bookingSlot(date, config).opensAt > nowMs - DAY_MS,
  );
  if (found === undefined) throw new Error('No target date found');
  return found;
}

/**
 * @param {number} nowMs
 * @param {import('./types.js').Config} config
 * @returns {string[]}
 */
export function openDates(nowMs, config) {
  return candidateDates(nowMs, config, leadDays(config) + 2).filter((date) => {
    const slot = bookingSlot(date, config);
    return slot.start > nowMs && slot.opensAt <= nowMs;
  });
}
