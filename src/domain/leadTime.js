/**
 * @param {string|null|undefined} rulesJson
 * @returns {import('./types.js').LeadRule[]}
 */
export function parseRules(rulesJson) {
  let parsed;
  try {
    parsed = JSON.parse(/** @type {string} */ (rulesJson));
  } catch {
    return [];
  }
  // An unset `parsed` (failed parse) must not be read here: it would hide a broken catch.
  const list = parsed === null ? null : parsed.ruleList;
  if (!Array.isArray(list)) return [];
  /** @type {import('./types.js').LeadRule[]} */
  const rules = [];
  for (const entry of list) {
    if (entry?.['$type$'] !== 'MaxLeadTime') continue;
    const minutes = /^(\d+)m$/.exec(String(entry.value));
    if (!minutes) continue;
    /** @type {import('./types.js').LeadRule} */
    const rule = { type: 'MaxLeadTime', valueMinutes: Number(minutes[1]) };
    if (entry.roomTypeId !== undefined) rule.roomTypeId = entry.roomTypeId;
    if (entry.roomId !== undefined) rule.roomId = entry.roomId;
    if (entry.neighborhoodId !== undefined) rule.neighborhoodId = entry.neighborhoodId;
    rules.push(rule);
  }
  return rules;
}

/**
 * @param {{centerRules:import('./types.js').LeadRule[],typeRules:import('./types.js').LeadRule[],roomTypeId:number}} args
 * @returns {number|null}
 */
export function leadMinutesFor({ centerRules, typeRules, roomTypeId }) {
  const wide = (/** @type {import('./types.js').LeadRule} */ r) =>
    r.roomId === undefined && r.neighborhoodId === undefined;
  const centerRule = centerRules.find((r) => wide(r) && r.roomTypeId === roomTypeId);
  // Rules read from the room type itself may omit the type id.
  const typeRule = typeRules.find((r) => wide(r) && (r.roomTypeId === undefined || r.roomTypeId === roomTypeId));
  const rule = centerRule ?? typeRule;
  return rule ? rule.valueMinutes : null;
}
