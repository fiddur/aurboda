import { describe, expect, test, vi } from 'vitest'

import type { ScreentimeCategory } from '../db/types.ts'
import type { PatternFailure, UserRegexRunner } from './user-regex.ts'

import { failingUserRegex, inProcessUserRegex } from '../test/in-process-user-regex.ts'
import { createRecentKeys } from './recent-keys.ts'
import {
  type CategorizableRecord,
  categoryResolver,
  categoryToStore,
  deepestCategory,
  REPEAT_WARNING_AFTER_MS,
  resolveCategories,
  screentimeRules,
} from './screentime-rules.ts'

const category = (
  name: string[],
  rule_regex?: string,
  partial: Partial<ScreentimeCategory> = {},
): ScreentimeCategory => ({
  created_at: new Date(0),
  id: `id-${name.join('-')}`,
  ignore_case: true,
  name,
  rule_regex,
  rule_type: rule_regex ? 'regex' : 'none',
  sort_order: 0,
  updated_at: new Date(0),
  ...partial,
})

const sampleCategories = [
  category(['Work'], 'Google Docs|libreoffice'),
  category(['Work', 'Programming'], 'GitHub|Stack Overflow|vscode|Visual Studio Code'),
  category(['Work', 'Programming', 'ActivityWatch'], 'ActivityWatch|aw-'),
  category(['Media']),
  category(['Media', 'Video'], 'YouTube|Netflix|VLC'),
  category(['Media', 'Social Media'], 'reddit|Facebook|Twitter'),
]

/** Counts the jobs and patterns it is given; a pattern in `failing` fails that way. */
const recordingRunner = (failing: Record<string, PatternFailure> = {}) => {
  const jobs: string[][] = []
  const failingRunner = failingUserRegex(failing)
  const runner: UserRegexRunner = {
    ...failingRunner,
    matchRecords: (user, patterns, records) => {
      jobs.push(patterns.map(({ source }) => source))
      return failingRunner.matchRecords(user, patterns, records)
    },
  }
  return { jobs, runner }
}

describe('screentimeRules', () => {
  test('only the categories with a regex are rules', () => {
    const rules = screentimeRules([...sampleCategories, category(['Off'], 'x', { rule_type: 'none' })])
    expect(rules.map((rule) => rule.category.name.at(-1))).toEqual([
      'Work',
      'Programming',
      'ActivityWatch',
      'Video',
      'Social Media',
    ])
  })

  test('respects ignore_case', () => {
    const rules = screentimeRules([category(['a'], 'x'), category(['b'], 'x', { ignore_case: false })])
    expect(rules.map((rule) => rule.flags)).toEqual(['im', 'm'])
  })
})

describe('deepestCategory', () => {
  const rules = screentimeRules([category(['A'], 'x'), category(['B', 'C'], 'x'), category(['D', 'E'], 'x')])

  test('the longest name path wins, the first on equal depth', () => {
    expect(deepestCategory(rules, [0, 1, 2])).toEqual(['B', 'C'])
    expect(deepestCategory(rules, [0])).toEqual(['A'])
    expect(deepestCategory(rules, [])).toBeNull()
  })
})

describe('resolveCategories', () => {
  const resolve = async (record: CategorizableRecord) =>
    (await resolveCategories('user', screentimeRules(sampleCategories), [record], inProcessUserRegex))
      .categories[0]

  test.each<[string, CategorizableRecord, string[] | null]>([
    ['the activity', { activity: 'vscode' }, ['Work', 'Programming']],
    ['the title', { activity: 'firefox', title: 'GitHub - Pull Requests' }, ['Work', 'Programming']],
    ['any case', { activity: 'VSCODE' }, ['Work', 'Programming']],
    ['part of the activity', { activity: 'org.videolan.vlc' }, ['Media', 'Video']],
    [
      'the deepest rule',
      { activity: 'aw-watcher-window', title: 'vscode' },
      ['Work', 'Programming', 'ActivityWatch'],
    ],
    [
      'the extra texts',
      { activity: 'firefox', extra: ['www.reddit.com'], title: 'Home' },
      ['Media', 'Social Media'],
    ],
    [
      'the deepest across all texts',
      { activity: 'libreoffice', extra: ['github.com'], title: null },
      ['Work', 'Programming'],
    ],
    ['nothing', { activity: 'slack', extra: ['example.org'], title: '' }, null],
  ])('matches %s', async (_name, record, expected) => {
    expect(await resolve(record)).toEqual(expected)
  })

  test('an empty text matches no rule, not even one that matches everything', async () => {
    const rules = screentimeRules([category(['Empty'], '^$')])
    const { categories } = await resolveCategories(
      'user',
      rules,
      [{ activity: 'app', title: '' }],
      inProcessUserRegex,
    )
    expect(categories).toEqual([null])
  })

  test('tests 500 records at a time and drops a failed rule from the next slices', async () => {
    const { jobs, runner } = recordingRunner({ slow: 'timeout' })
    const rules = screentimeRules([category(['Slow', 'Rule'], 'slow'), category(['Work'], 'work')])
    const records = Array.from({ length: 1001 }, () => ({ activity: 'slow work' }))

    const { categories, failed } = await resolveCategories('user', rules, records, runner)

    expect(categories).toEqual(records.map(() => ['Work']))
    expect([...failed]).toEqual([[rules[0], 'timeout']])
    expect(jobs).toEqual([['slow', 'work'], ['work'], ['work']])
  })
})

describe('categoryToStore', () => {
  test.each<[string[] | null, string[] | null, string[] | null]>([
    [['Work', 'Code'], null, ['Work', 'Code']],
    [['Work', 'Code'], ['Work'], ['Work', 'Code']],
    [
      ['Work', 'Code'],
      ['Media', 'Video'],
      ['Media', 'Video'],
    ],
    [['Work'], ['Work', 'Code'], ['Work', 'Code']],
    [null, ['Work'], ['Work']],
    [null, null, null],
  ])('after a timeout, stored %j and resolved %j gives %j', (stored, resolved, expected) => {
    expect(categoryToStore(stored, resolved, true)).toEqual(expected)
    expect(categoryToStore(stored, resolved, false)).toEqual(resolved)
  })
})

describe('categoryResolver', () => {
  test('skips a failed rule for the rest of the run and warns once, naming each', async () => {
    const { jobs, runner } = recordingRunner({ slow: 'timeout' })
    const warn = vi.fn(async () => undefined)
    const { reportFailures, resolve } = categoryResolver(
      'user',
      [category(['Broken'], '('), category(['Work', 'Slow'], 'slow'), category(['Work'], 'work')],
      { recentWarnings: createRecentKeys({ ttlMs: REPEAT_WARNING_AFTER_MS }), runner, warn },
    )

    expect(await resolve([{ activity: 'slow work' }])).toEqual([['Work']])
    expect(await resolve([{ activity: 'work' }, { activity: '(' }])).toEqual([['Work'], null])
    await reportFailures()

    expect(jobs).toEqual([['(', 'slow', 'work'], ['work']])
    expect(warn.mock.calls).toEqual([
      [
        'user',
        'sync',
        'Screen time category rules skipped: Broken (not a valid regular expression), Work > Slow (took too long)',
        { category_ids: ['id-Broken', 'id-Work-Slow'] },
      ],
    ])
  })

  test('repeats the same warning only after six hours; another one is written at once', async () => {
    let at = 0
    const recentWarnings = createRecentKeys({ now: () => at, ttlMs: REPEAT_WARNING_AFTER_MS })
    const warned: string[] = []
    const warn = async (user: string, _category: string, message: string) => {
      warned.push(`${user}: ${message.replace(/^.*skipped: /, '')}`)
    }
    const run = async (user: string, ...names: string[]) => {
      const { reportFailures, resolve } = categoryResolver(
        user,
        names.map((name) => category([name], '(')),
        { recentWarnings, runner: inProcessUserRegex, warn },
      )
      await resolve([{ activity: 'app' }])
      await reportFailures()
    }

    await run('a', 'One')
    await run('a', 'One')
    expect(warned).toEqual(['a: One (not a valid regular expression)'])

    await run('a', 'Two')
    await run('b', 'One')
    expect(warned.slice(1)).toEqual([
      'a: Two (not a valid regular expression)',
      'b: One (not a valid regular expression)',
    ])

    at = REPEAT_WARNING_AFTER_MS - 1
    await run('a', 'One')
    expect(warned).toHaveLength(3)
    at = REPEAT_WARNING_AFTER_MS
    await run('a', 'One')
    expect(warned).toHaveLength(4)
  })

  test('says whether a rule has timed out, not whether one is invalid', async () => {
    const resolverWith = (failure: PatternFailure) =>
      categoryResolver('user', sampleCategories, {
        runner: failingUserRegex({ 'ActivityWatch|aw-': failure }),
      })
    const slow = resolverWith('timeout')
    const broken = resolverWith('invalid')
    expect(slow.timedOut()).toBe(false)

    await slow.resolve([{ activity: 'aw-qt' }])
    await broken.resolve([{ activity: 'aw-qt' }])

    expect(slow.timedOut()).toBe(true)
    expect(broken.timedOut()).toBe(false)
  })

  test('has nothing to report when every rule worked', async () => {
    const warn = vi.fn(async () => undefined)
    const { reportFailures, resolve } = categoryResolver('user', sampleCategories, {
      runner: inProcessUserRegex,
      warn,
    })
    await resolve([{ activity: 'vscode' }])
    await reportFailures()

    expect(warn).not.toHaveBeenCalled()
  })
})
