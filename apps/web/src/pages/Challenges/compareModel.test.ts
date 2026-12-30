import type { ChallengeBreakdownItem, ChallengeSpec, ChallengeStanding } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { cellText, compareTable, type CompareRow, differencesOnly } from './compareModel'

const testRow = (id: string, reference: { value: number } | undefined = { value: 10 }) => ({
  better: 'higher' as const,
  id,
  name: `Test ${id}`,
  ...(reference ? { reference } : {}),
  source: { metric: 'vo2_max', pick: 'latest' as const, type: 'metric' as const },
  window_months: 12,
})

const assessment: ChallengeSpec = {
  aggregation: 'change',
  bucket_size: 'auto',
  pattern: 'scorecard',
  scorecard: {
    areas: [
      { id: 'heart', name: 'Heart', rows: [testRow('vo2'), testRow('rest')] },
      { id: 'grip', name: 'Grip', rows: [testRow('hang'), { ...testRow('note'), reference: undefined }] },
      { id: 'notes', name: 'Notes', rows: [{ ...testRow('memo'), reference: undefined }] },
    ],
    name: 'Our tests',
  },
  source_type: 'scorecard',
  unit: 'points',
}

const strength: ChallengeSpec = {
  aggregation: 'pct_change',
  bucket_size: 'auto',
  pattern: 'strength_score',
  source_type: 'metric',
  unit: '%',
}

const profile = (name: string) => `https://aurboda.example/u/${name}`

const item = (id: string, baseline: number | null, current: number | null): ChallengeBreakdownItem => ({
  baseline,
  current,
  id,
})

const standing = (name: string, breakdown?: ChallengeBreakdownItem[]): ChallengeStanding => ({
  ...(breakdown ? { breakdown } : {}),
  buckets: [],
  display_name: name,
  identity_base_url: profile(name),
  last_updated: null,
  stale: false,
  status: 'active',
  total: 0,
})

const ella = standing('ella', [item('vo2', 60, 84), item('rest', 90, 90), item('hang', 100, 140)])
const maja = standing('maja', [item('vo2', 92, 92), item('rest', 90, 90)])

const texts = (row: CompareRow | undefined) => row?.cells.map(cellText)

describe('compareTable', () => {
  test('puts you first, then the others as the leaderboard has them, each with its own colour', () => {
    const table = compareTable(assessment, [ella, maja, standing('ivar')], profile('maja'))
    expect(table?.members.map((m) => [m.name, m.isYou])).toEqual([
      ['maja', true],
      ['ella', false],
      ['ivar', false],
    ])
    const colors = compareTable(assessment, [ella, maja], undefined)?.members.map((m) => m.color)
    expect(table?.members[0].color).toBe(colors?.[1])
  })

  test('has an area for each with a test that gives points, and only those tests', () => {
    const table = compareTable(assessment, [ella, maja], undefined)
    expect(table?.sections.map((s) => [s.head?.name, s.rows.map((r) => r.name)])).toEqual([
      ['Heart', ['Test vo2', 'Test rest']],
      ['Grip', ['Test hang']],
    ])
  })

  test('a cell is the points now and the gain, capped as they count', () => {
    const [heart, grip] = compareTable(assessment, [ella, maja], undefined)?.sections ?? []
    expect(texts(heart.rows[0])).toEqual([
      { gain: '+24', points: '84' },
      { gain: '±0', points: '92' },
    ])
    expect(texts(grip.rows[0])).toEqual([
      { gain: '+25', note: 'counts as 125', points: '140' },
      { points: '—' },
    ])
    expect(texts(heart.head ?? undefined)).toEqual([
      { gain: '+12', points: '87' },
      { gain: '±0', points: '91' },
    ])
  })

  test('marks the highest points and the largest gain of a row, not where all are equal', () => {
    const [heart, grip] = compareTable(assessment, [ella, maja], undefined)?.sections ?? []
    const marks = (row: CompareRow) => row.cells.map((c) => [c.topPoints, c.topGain])
    expect(marks(heart.rows[0])).toEqual([
      [false, true],
      [true, false],
    ])
    expect(marks(heart.rows[1])).toEqual([
      [false, false],
      [false, false],
    ])
    expect(marks(grip.rows[0])).toEqual([
      [true, true],
      [false, false],
    ])
  })

  test('a drop is never the largest gain', () => {
    const table = compareTable(
      assessment,
      [standing('ella', [item('vo2', 60, 55)]), standing('maja', [item('vo2', 60, 50)])],
      undefined,
    )
    expect(table?.sections[0].rows[0].cells.map((c) => c.topGain)).toEqual([false, false])
  })

  test('muscle groups are one list, without a gain before there is a start value', () => {
    const table = compareTable(
      strength,
      [standing('ella', [item('chest', 60, 66), item('glutes', null, 40)]), standing('maja')],
      undefined,
    )
    expect(table?.sections).toHaveLength(1)
    expect(table?.sections[0].head).toBeUndefined()
    const row = (name: string) => table?.sections[0].rows.find((r) => r.name === name)
    expect(texts(row('Chest'))).toEqual([{ gain: '+6', points: '66' }, { points: '—' }])
    expect(texts(row('Glutes'))).toEqual([{ points: '40' }, { points: '—' }])
  })

  test('is not there for other challenges, nor before anyone has a result', () => {
    expect(compareTable({ ...strength, pattern: 'vo2_max' }, [ella], undefined)).toBeNull()
    expect(compareTable(assessment, [standing('ella'), standing('maja', [])], undefined)).toBeNull()
  })
})

describe('differencesOnly', () => {
  test('leaves out rows nobody has a result in, and where all are level and none moved', () => {
    const table = compareTable(
      assessment,
      [
        standing('ella', [item('vo2', 80, 90), item('rest', 90, 90)]),
        standing('maja', [item('vo2', 80, 90), item('rest', 90, 90)]),
      ],
      undefined,
    )
    expect(differencesOnly(table?.sections ?? []).map((s) => s.rows.map((r) => r.id))).toEqual([['vo2']])
  })

  test('a result only some have is a difference', () => {
    const table = compareTable(assessment, [ella, maja], undefined)
    expect(differencesOnly(table?.sections ?? []).map((s) => s.rows.map((r) => r.id))).toEqual([
      ['vo2'],
      ['hang'],
    ])
  })
})
