import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { InputEndedError } from '../../src/application/errors.js'
import { askChoice, askMany, askText } from '../../src/application/prompts.js'
import { createReadlinePrompter } from '../../src/infrastructure/readlinePrompter.js'
import { createMemoryLogger, createScriptedPrompter } from '../support/fakes.js'

const options = [
  { label: 'One', value: 'a' },
  { label: 'Two', value: 'b' },
  { label: 'Three', value: 'c' },
]

describe('askText', () => {
  it('trims and re-asks until parse accepts', async () => {
    const prompter = createScriptedPrompter(['x', '  42  '])
    const value = await askText({ prompter }, 'Number?', {
      parse: (raw) => (/^\d+$/.test(raw) ? Number(raw) : undefined),
    })
    expect(value).toBe(42)
    expect(prompter.asked).toEqual(['Number?', 'Number?'])
  })

  it('returns the fallback for a blank answer without parsing it', async () => {
    const prompter = createScriptedPrompter(['  '])
    expect(await askText({ prompter }, 'Zone', { fallback: 'UTC', parse: () => undefined })).toBe(
      'UTC',
    )
  })

  it('hands a blank answer to parse when there is no fallback', async () => {
    const prompter = createScriptedPrompter([''])
    expect(
      await askText({ prompter }, 'Q', { parse: (raw) => (raw === '' ? null : raw) }),
    ).toBeNull()
  })

  it('returns the trimmed text without a parser', async () => {
    expect(await askText({ prompter: createScriptedPrompter([' hi ']) }, 'Q')).toBe('hi')
  })
})

describe('askChoice', () => {
  it('lists the options and returns the chosen value', async () => {
    const logger = createMemoryLogger()
    expect(
      await askChoice(
        { prompter: createScriptedPrompter(['2']), say: logger.info },
        'Pick',
        options,
      ),
    ).toBe('b')
    expect(logger.lines).toEqual(['  1) One', '  2) Two', '  3) Three'])
  })

  it.each([['0'], ['4'], ['x'], ['1x'], ['x1'], ['1.5'], ['-1'], ['']])(
    're-asks the answer %j',
    async (bad) => {
      const prompter = createScriptedPrompter([bad, '3'])
      expect(await askChoice({ prompter, say: createMemoryLogger().info }, 'Pick', options)).toBe(
        'c',
      )
      expect(prompter.asked).toHaveLength(2)
    },
  )

  it('accepts the first and the last option', async () => {
    const logger = createMemoryLogger()
    expect(
      await askChoice(
        { prompter: createScriptedPrompter(['1']), say: logger.info },
        'Pick',
        options,
      ),
    ).toBe('a')
    expect(
      await askChoice(
        { prompter: createScriptedPrompter(['3']), say: logger.info },
        'Pick',
        options,
      ),
    ).toBe('c')
  })
})

describe('askChoice with many options', () => {
  it('accepts a two-digit number', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ label: `L${i}`, value: i }))
    expect(
      await askChoice(
        { prompter: createScriptedPrompter(['12']), say: createMemoryLogger().info },
        'Pick',
        many,
      ),
    ).toBe(11)
    expect(
      await askMany(
        { prompter: createScriptedPrompter(['11 12']), say: createMemoryLogger().info },
        'Pick',
        many,
        { allowEmpty: false },
      ),
    ).toEqual([10, 11])
  })
})

describe('askMany', () => {
  const ask = (
    /** @type {string[]} */ answers,
    /** @type {{allowEmpty?:boolean}|undefined} */ flags = undefined,
  ) => {
    const prompter = createScriptedPrompter(answers)
    return askMany({ prompter, say: createMemoryLogger().info }, 'Pick', options, flags).then(
      (value) => ({ value, asked: prompter.asked }),
    )
  }

  it.each([
    ['3,1', ['c', 'a']],
    ['2 3', ['b', 'c']],
    ['1, 2 ,3', ['a', 'b', 'c']],
    ['2,2,1,2', ['b', 'a']],
  ])('returns the values in the order typed for %j', async (typed, values) => {
    expect((await ask([typed])).value).toEqual(values)
  })

  it.each([['0'], ['4'], ['1,4'], ['1,x'], ['x1'], ['1.5'], ['']])('re-asks %j', async (bad) => {
    const { value, asked } = await ask([bad, '2'])
    expect(value).toEqual(['b'])
    expect(asked).toHaveLength(2)
  })

  it('accepts a blank answer with allowEmpty', async () => {
    expect(await ask(['  '], { allowEmpty: true })).toEqual({ value: [], asked: ['Pick'] })
  })

  it('still re-asks an invalid answer with allowEmpty', async () => {
    expect((await ask(['9', '1'], { allowEmpty: true })).value).toEqual(['a'])
  })
})

describe('createReadlinePrompter', () => {
  it('reads answers in sequence, shows the questions and rejects at the end of input', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const prompter = createReadlinePrompter({ input, output })
    input.write('first\nsecond\n')
    expect(await prompter.ask('A?')).toBe('first')
    expect(await prompter.ask('B?')).toBe('second')
    const pending = prompter.ask('C?')
    input.end()
    await expect(pending).rejects.toBeInstanceOf(InputEndedError)
    await expect(pending).rejects.toThrow('no more input')
    await expect(prompter.ask('D?')).rejects.toThrow('no more input')
    expect(output.read().toString()).toBe('A? B? C? D? ')
    prompter.close()
  })
})
