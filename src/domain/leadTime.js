/**
 * @param {string|null|undefined} rulesJson
 * @returns {import('./types.js').LeadRule[]}
 */
export function parseRules(rulesJson) {
  let parsed;
  // Stryker disable BlockStatement: an emptied catch leaves `parsed` unset, which also yields no rules
  try {
    parsed = JSON.parse(/** @type {string} */ (rulesJson));
  } catch {
    return [];
  }
  // Stryker restore BlockStatement
  const list = parsed?.ruleList;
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
    rules.push(rule);
  }
  return rules;
}

/**
 * @param {{centerRules:import('./types.js').LeadRule[],typeRules:import('./types.js').LeadRule[],roomTypeId:number}} args
 * @returns {number|null}
 */
export function leadMinutesFor({ centerRules, typeRules, roomTypeId }) {
  const centerRule = centerRules.find((r) => r.roomTypeId === roomTypeId);
  // Rules read from the room type itself may omit the type id.
  const typeRule = typeRules.find((r) => r.roomTypeId === undefined || r.roomTypeId === roomTypeId);
  const rule = centerRule ?? typeRule;
  return rule ? rule.valueMinutes : null;
}
