import { describe, expect, test } from 'vitest'
import { leadMinutesFor, parseRules } from '../../src/domain/leadTime.js'

describe('parseRules', () => {
  test('keeps MaxLeadTime entries only', () => {
    const json =
      '{"centerId":20,"ruleList":[{"$type$":"MaxLeadTime","value":"8640m","roomTypeId":30},{"$type$":"MaxDuration","value":"600m","roomTypeId":30}]}'
    expect(parseRules(json)).toStrictEqual([
      { type: 'MaxLeadTime', valueMinutes: 8640, roomTypeId: 30 },
    ])
  })

  test('keeps the room id of a room-scoped rule', () => {
    const json = '{"ruleList":[{"$type$":"MaxLeadTime","value":"60m","roomId":5}]}'
    expect(parseRules(json)).toStrictEqual([{ type: 'MaxLeadTime', valueMinutes: 60, roomId: 5 }])
  })

  test('keeps the neighborhood id of a scoped rule', () => {
    const json = '{"ruleList":[{"$type$":"MaxLeadTime","value":"60m","neighborhoodId":8}]}'
    expect(parseRules(json)).toStrictEqual([
      { type: 'MaxLeadTime', valueMinutes: 60, neighborhoodId: 8 },
    ])
  })

  test.each([
    ['invalid JSON', 'not json'],
    ['null', null],
    ['undefined', undefined],
    ['empty string', ''],
    ['no rule list', '{}'],
    ['JSON null', 'null'],
    ['non-array rule list', '{"ruleList":3}'],
    ['unparsable value', '{"ruleList":[{"$type$":"MaxLeadTime","value":"soon"}]}'],
    ['non-minute unit', '{"ruleList":[{"$type$":"MaxLeadTime","value":"5h"}]}'],
    ['value with a prefix', '{"ruleList":[{"$type$":"MaxLeadTime","value":"in 5m"}]}'],
    ['value with a suffix', '{"ruleList":[{"$type$":"MaxLeadTime","value":"5min"}]}'],
    ['null entry', '{"ruleList":[null]}'],
  ])('%s gives no rules', (_name, input) => {
    expect(parseRules(input)).toEqual([])
  })
})

describe('leadMinutesFor', () => {
  /** @param {number} valueMinutes @param {number} roomTypeId */
  const rule = (valueMinutes, roomTypeId) => ({ type: 'MaxLeadTime', valueMinutes, roomTypeId })

  test.each([
    ['center rule wins over type rule', [rule(8640, 30)], [rule(64800, 30)], 8640],
    ['type rule when the center has none', [], [rule(64800, 30)], 64800],
    ['type rule that omits the type id', [], [{ type: 'MaxLeadTime', valueMinutes: 64800 }], 64800],
    ['no rules', [], [], null],
    [
      'room-scoped center rule is skipped',
      [{ type: 'MaxLeadTime', valueMinutes: 1, roomTypeId: 30, roomId: 5 }, rule(8640, 30)],
      [],
      8640,
    ],
    [
      'room-scoped type rule is ignored',
      [],
      [{ type: 'MaxLeadTime', valueMinutes: 1, roomId: 5 }],
      null,
    ],
    [
      'neighborhood-scoped center rule is ignored',
      [{ type: 'MaxLeadTime', valueMinutes: 1, roomTypeId: 30, neighborhoodId: 8 }],
      [],
      null,
    ],
    [
      'neighborhood-scoped type rule is ignored',
      [],
      [{ type: 'MaxLeadTime', valueMinutes: 1, neighborhoodId: 8 }],
      null,
    ],
    ['center rule for another type is ignored', [rule(8640, 31)], [], null],
    ['type rule for another type is ignored', [], [rule(64800, 31)], null],
    ['falls back past a center rule for another type', [rule(8640, 31)], [rule(64800, 30)], 64800],
  ])('%s', (_name, centerRules, typeRules, expected) => {
    expect(leadMinutesFor({ centerRules, typeRules, roomTypeId: 30 })).toBe(expected)
  })
})
