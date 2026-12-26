import { describe, expect, test } from 'vitest'

import type { ScreentimeCategory } from '../db/types.ts'

import { inProcessUserRegex } from '../test/in-process-user-regex.ts'
import {
  desiredSegmentRows,
  keepStoredCategories,
  recordParts,
  sameSegmentRows,
  toProductivityParts,
} from './productivity-segments.ts'
import { categoryResolver } from './screentime-rules.ts'

const category = (name: string[], rule_regex: string): ScreentimeCategory => ({
  created_at: new Date(0),
  id: name.join('/'),
  ignore_case: true,
  name,
  rule_regex,
  rule_type: 'regex',
  sort_order: 0,
  updated_at: new Date(0),
})

describe('recordParts', () => {
  test('a record without segments has no parts', () => {
    expect(recordParts({ duration_sec: 60, title: 'x' })).toEqual([])
    expect(recordParts({ browser_segments: null, duration_sec: 60 })).toEqual([])
    expect(recordParts({ browser_segments: [], duration_sec: 60 })).toEqual([])
  })

  test('contiguous segments cover the record', () => {
    expect(
      recordParts({
        browser_segments: [
          { duration_sec: 30, hostname: 'a.example', offset_sec: 0, path: '/x', title: 'A' },
          { duration_sec: 30, hostname: 'b.example', offset_sec: 30 },
        ],
        duration_sec: 60,
        title: 'Browser',
      }),
    ).toEqual([
      {
        context: 'a.example',
        duration_sec: 30,
        match: ['a.example', '/x', 'a.example/x'],
        offset_sec: 0,
        title: 'A',
      },
      {
        context: 'b.example',
        duration_sec: 30,
        match: ['b.example', 'b.example'],
        offset_sec: 30,
        title: 'Browser',
      },
    ])
  })

  test('gaps in the middle and at the end are uncovered parts under the record title', () => {
    expect(
      recordParts({
        browser_segments: [
          { duration_sec: 10, hostname: 'a.example', offset_sec: 0 },
          { duration_sec: 10, hostname: 'b.example', offset_sec: 20 },
        ],
        duration_sec: 40,
        title: 'Browser',
      }).map(({ context, duration_sec, match, offset_sec, title }) => [
        offset_sec,
        duration_sec,
        context,
        title,
        match,
      ]),
    ).toEqual([
      [0, 10, 'a.example', 'Browser', ['a.example', 'a.example']],
      [10, 10, undefined, 'Browser', []],
      [20, 10, 'b.example', 'Browser', ['b.example', 'b.example']],
      [30, 10, undefined, 'Browser', []],
    ])
  })

  test('rounds fractional offsets and cuts a segment that runs past the record', () => {
    expect(
      recordParts({
        browser_segments: [
          { duration_sec: 9.6, hostname: 'a.example', offset_sec: 0.4 },
          { duration_sec: 100, hostname: 'b.example', offset_sec: 10 },
        ],
        duration_sec: 30,
      }).map(({ context, duration_sec, offset_sec }) => [offset_sec, duration_sec, context]),
    ).toEqual([
      [0, 10, 'a.example'],
      [10, 20, 'b.example'],
    ])
  })

  test('an overlapped stretch belongs to the first segment covering it', () => {
    expect(
      recordParts({
        browser_segments: [
          { duration_sec: 20, hostname: 'a.example', offset_sec: 0 },
          { duration_sec: 20, hostname: 'b.example', offset_sec: 10 },
        ],
        duration_sec: 30,
      }).map(({ context, duration_sec, offset_sec }) => [offset_sec, duration_sec, context]),
    ).toEqual([
      [0, 10, 'a.example'],
      [10, 10, 'a.example'],
      [20, 10, 'b.example'],
    ])
  })
})

describe('desiredSegmentRows', () => {
  const start = new Date('2026-01-05T12:00:00Z')
  const record = {
    activity: 'Firefox',
    browser_segments: [
      { duration_sec: 10, hostname: 'git.example', offset_sec: 0, path: '/repo' },
      { duration_sec: 10, hostname: 'news.example', offset_sec: 10, path: '/today' },
      { duration_sec: 10, hostname: 'docs.example', offset_sec: 20 },
      { duration_sec: 10, hostname: 'tv.example', offset_sec: 30, title: 'Watching' },
    ],
    duration_sec: 50,
    id: 'r1',
    start_time: start,
    title: 'Firefox window',
  }
  const resolver = (categories: ScreentimeCategory[]) =>
    categoryResolver('user', categories, { runner: inProcessUserRegex })
  const rules = resolver([
    category(['Browsing'], 'Firefox'),
    category(['Browsing', 'Code'], '^git\\.example/repo$'),
    category(['Browsing', 'News'], '^/today$'),
    category(['Browsing', 'Docs'], '^docs\\.example$'),
    category(['Video'], 'tv\\.example'),
  ])

  test('matches the site, the path and site plus path; the deepest category wins, the first on a tie', async () => {
    const [rows] = await desiredSegmentRows([record], rules)
    expect(rows.map((row) => [row.context ?? null, row.resolved_category])).toEqual([
      ['git.example', ['Browsing', 'Code']],
      ['news.example', ['Browsing', 'News']],
      ['docs.example', ['Browsing', 'Docs']],
      ['tv.example', ['Browsing']],
      [null, ['Browsing']],
    ])
  })

  test('places each part in time and keeps a tab title', async () => {
    const [rows] = await desiredSegmentRows([record], rules)
    expect(rows[3]).toEqual({
      context: 'tv.example',
      duration_sec: 10,
      end_time: new Date('2026-01-05T12:00:40Z'),
      productivity_id: 'r1',
      resolved_category: ['Browsing'],
      start_time: new Date('2026-01-05T12:00:30Z'),
      title: 'Watching',
    })
  })

  test('the uncovered part falls under the app rule, or none', async () => {
    const [rows] = await desiredSegmentRows([record], resolver([category(['Video'], 'tv')]))
    expect(rows.at(-1)?.resolved_category).toBeNull()
  })

  test('answers each record with its own rows', async () => {
    const other = {
      ...record,
      browser_segments: [{ duration_sec: 50, hostname: 'tv.example', offset_sec: 0 }],
      id: 'r3',
    }
    const rows = await desiredSegmentRows(
      [record, { ...record, browser_segments: [], id: 'r2' }, other],
      resolver([category(['Video'], 'tv\\.example')]),
    )

    expect(rows.map((own) => own.map((row) => [row.productivity_id, row.resolved_category]))).toEqual([
      [
        ['r1', null],
        ['r1', null],
        ['r1', null],
        ['r1', ['Video']],
        ['r1', null],
      ],
      [],
      [['r3', ['Video']]],
    ])
  })

  test('sameSegmentRows compares every stored field', async () => {
    const [rows] = await desiredSegmentRows([record], rules)
    expect(sameSegmentRows(rows, (await desiredSegmentRows([record], rules))[0])).toBe(true)
    expect(sameSegmentRows(rows, rows.slice(1))).toBe(false)
    expect(
      sameSegmentRows(
        rows,
        rows.map((row, i) => (i === 0 ? { ...row, resolved_category: null } : row)),
      ),
    ).toBe(false)
  })
})

describe('keepStoredCategories', () => {
  const row = (offsetSec: number, context: string, resolved_category: string[] | null, duration_sec = 60) => {
    const start = Date.parse('2026-01-05T12:00:00Z') + offsetSec * 1000
    return {
      context,
      duration_sec,
      end_time: new Date(start + duration_sec * 1000),
      productivity_id: 'p',
      resolved_category,
      start_time: new Date(start),
    }
  }
  const stored = [row(0, 'git.example', ['Work', 'Code']), row(60, 'news.example', ['News'])]
  const desired = [
    row(0, 'git.example', null, 90),
    row(60, 'tv.example', null),
    row(120, 'news.example', ['News']),
  ]

  test('after a timeout a part that was stored keeps its category, also when it grew', () => {
    expect(keepStoredCategories(desired, stored, true)).toEqual([
      row(0, 'git.example', ['Work', 'Code'], 90),
      row(60, 'tv.example', null),
      row(120, 'news.example', ['News']),
    ])
  })

  test('without a timeout the new answer stands', () => {
    expect(keepStoredCategories(desired, stored, false)).toEqual(desired)
  })
})

describe('toProductivityParts', () => {
  test('gives each part its rounded offset from the record start and leaves out what it lacks', () => {
    const start = new Date('2026-01-02T12:00:00Z')
    const row = (offsetMs: number, partial: object) => ({
      duration_sec: 60,
      end_time: new Date(+start + offsetMs + 60_000),
      productivity_id: 'p',
      resolved_category: null,
      start_time: new Date(+start + offsetMs),
      ...partial,
    })
    expect(
      toProductivityParts(start, [
        row(0, {}),
        row(60_400, { context: 'git.example', resolved_category: ['Work'], title: 'Repo' }),
      ]),
    ).toEqual([
      { duration_sec: 60, offset_sec: 0 },
      {
        context: 'git.example',
        duration_sec: 60,
        offset_sec: 60,
        resolved_category: ['Work'],
        title: 'Repo',
      },
    ])
  })
})
