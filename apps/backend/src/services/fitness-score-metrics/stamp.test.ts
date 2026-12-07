import { describe, expect, test } from 'vitest'

import { FITNESS_SCORE_METRIC_VERSION, fitnessScoreStamp, type FitnessScoreStampInputs } from './stamp.ts'

const aggregate = (count: number) => ({ changed_at: `2026-06-0${count} 07:00:00+00`, count, deleted: 0 })

const records: NonNullable<FitnessScoreStampInputs['records']> = {
  activity_types: ['strength_training', 'calisthenics'],
  aggregates: {
    activities: aggregate(1),
    item_value_aliases: aggregate(2),
    item_value_identities: aggregate(3),
    shared_exercises: aggregate(4),
    weight: { ...aggregate(5), deleted: 0 },
  },
  catalog_version: 'c1',
}

const base: FitnessScoreStampInputs = {
  metrics: { vo2_max: aggregate(1), weight: aggregate(2) },
  records,
  scorecard: { id: 'card', updated_at: new Date('2026-06-01T00:00:00Z') },
  sex: 'male',
  timezone: 'UTC',
  today: '2026-06-10',
}

describe('fitnessScoreStamp', () => {
  test('without a scorecard it is the version alone', () => {
    expect(fitnessScoreStamp({ ...base, scorecard: null })).toBe(
      JSON.stringify([FITNESS_SCORE_METRIC_VERSION, null]),
    )
  })

  test('the same for the same inputs, whatever the order of metrics and activity types', () => {
    expect(
      fitnessScoreStamp({
        ...base,
        metrics: { weight: aggregate(2), vo2_max: aggregate(1) },
        records: { ...records, activity_types: ['calisthenics', 'strength_training'] },
      }),
    ).toBe(fitnessScoreStamp(base))
  })

  test('changes with each ingredient', () => {
    const variants: FitnessScoreStampInputs[] = [
      { ...base, scorecard: { id: 'other', updated_at: new Date('2026-06-01T00:00:00Z') } },
      { ...base, scorecard: { id: 'card', updated_at: new Date('2026-06-02T00:00:00Z') } },
      { ...base, timezone: 'Europe/Stockholm' },
      { ...base, sex: 'female' },
      { ...base, sex: null },
      { ...base, today: '2026-06-11' },
      { ...base, metrics: { ...base.metrics, vo2_max: aggregate(3) } },
      { ...base, metrics: { ...base.metrics, broad_jump: aggregate(1) } },
      { ...base, records: undefined },
      { ...base, records: { ...records, activity_types: ['strength_training'] } },
      { ...base, records: { ...records, catalog_version: 'c2' } },
      ...(['activities', 'item_value_identities', 'item_value_aliases', 'shared_exercises'] as const).map(
        (key) => ({
          ...base,
          records: { ...records, aggregates: { ...records.aggregates, [key]: aggregate(9) } },
        }),
      ),
    ]
    const stamps = new Set([fitnessScoreStamp(base), ...variants.map(fitnessScoreStamp)])
    expect(stamps.size).toBe(variants.length + 1)
  })
})
