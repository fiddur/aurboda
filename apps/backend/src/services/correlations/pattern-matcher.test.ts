import { describe, expect, test } from 'vitest'

import type { UserRegexRunner } from '../user-regex.ts'

import { inProcessUserRegex } from '../../test/in-process-user-regex.ts'
import { buildPatternMatcher } from './pattern-matcher.ts'

describe('buildPatternMatcher', () => {
  test('matches a regular expression ignoring case', async () => {
    const matches = await buildPatternMatcher(
      'user',
      ['^head|tea$', ''],
      ['Headache', 'green tea', 'teapot', ''],
      inProcessUserRegex,
    )

    expect(matches('^head|tea$', 'Headache')).toBe(true)
    expect(matches('^head|tea$', 'green tea')).toBe(true)
    expect(matches('^head|tea$', 'teapot')).toBe(false)
    expect(matches('', '')).toBe(true)
  })

  test('searches for an invalid pattern as plain text', async () => {
    const matches = await buildPatternMatcher('user', ['C++ ('], ['c++ (work)', 'c'], inProcessUserRegex)

    expect(matches('C++ (', 'c++ (work)')).toBe(true)
    expect(matches('C++ (', 'c')).toBe(false)
  })

  test('a pattern that takes too long matches nothing', async () => {
    const slow: UserRegexRunner = {
      ...inProcessUserRegex,
      matchRecords: async (_user, _patterns, records) => ({
        failed: new Map([[0, 'timeout']]),
        matches: records.map(() => []),
      }),
    }
    const matches = await buildPatternMatcher('user', ['a'], ['a'], slow)

    expect(matches('a', 'a')).toBe(false)
  })

  test('refuses a pattern or value it was not given', async () => {
    const matches = await buildPatternMatcher('user', ['a'], ['a'], inProcessUserRegex)

    expect(() => matches('b', 'a')).toThrow('not given')
    expect(() => matches('a', 'b')).toThrow('not given')
  })
})
