import type { DataSchemaDefinition } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  defaultAggregation,
  formatBestSet,
  formatMeasure,
  formatSet,
  formatOneDecimal,
  formatSetCount,
  formatSets,
  measurableTypes,
  measureFilter,
  measureFilterPath,
  measureGoalLabel,
  measureOptions,
  measureSet,
  muscleGroupEntries,
  recordBadge,
  topSet,
  trendParts,
} from './measures'

const THIN = ' '

describe('formatMeasure', () => {
  test('volume groups thousands with a thin space and drops decimals', () => {
    expect(formatMeasure('volume', 4320)).toBe(`4${THIN}320 kg`)
    expect(formatMeasure('volume', 1_234_567.6)).toBe(`1${THIN}234${THIN}568 kg`)
    expect(formatMeasure('volume', 640)).toBe('640 kg')
  })

  test('weights keep one decimal and drop a trailing .0', () => {
    expect(formatMeasure('e1rm', 102.5)).toBe('102.5 kg')
    expect(formatMeasure('max_weight', 100)).toBe('100 kg')
    expect(formatMeasure('e1rm', 106.66)).toBe('106.7 kg')
  })

  test('set count is a bare number, with one decimal when fractional', () => {
    expect(formatMeasure('set_count', 24)).toBe('24')
    expect(formatMeasure('set_count', 2.5)).toBe('2.5')
  })

  test('reps are a plain integer with a unit', () => {
    expect(formatMeasure('total_reps', 120)).toBe('120 reps')
    expect(formatMeasure('max_reps', 41.6)).toBe('42 reps')
  })

  test('weights and volume follow the unit, stored kg converted', () => {
    expect(formatMeasure('e1rm', 100, 'lb')).toBe('220.5 lb')
    expect(formatMeasure('max_weight', 81.6466, 'lb')).toBe('180 lb')
    expect(formatMeasure('volume', 1000, 'lb')).toBe(`2${THIN}205 lb`)
    expect(formatMeasure('total_reps', 120, 'lb')).toBe('120 reps')
  })

  test('max time is m:ss', () => {
    expect(formatMeasure('max_time', 90)).toBe('1:30')
    expect(formatMeasure('max_time', 5)).toBe('0:05')
    expect(formatMeasure('max_time', 3725)).toBe('62:05')
  })
})

describe('formatBestSet', () => {
  test('weight then reps', () => {
    expect(formatBestSet({ reps: 5, weight: 80 })).toBe('80 kg × 5')
    expect(formatBestSet({ reps: 3, weight: 102.5 })).toBe('102.5 kg × 3')
  })

  test('in lb', () => {
    expect(formatBestSet({ reps: 5, weight: 81.6466 }, 'lb')).toBe('180 lb × 5')
  })
})

describe('recordBadge', () => {
  test('names the measure after PR, keeping the e1RM case', () => {
    expect(recordBadge('e1rm')).toBe('PR e1RM')
    expect(recordBadge('max_weight')).toBe('PR weight')
    expect(recordBadge('max_reps')).toBe('PR reps')
    expect(recordBadge('max_time')).toBe('PR hold')
  })
})

describe('formatSet', () => {
  test('reps and weight', () => {
    expect(formatSet({ reps: 8, weight: 80 })).toBe('8×80 kg')
  })

  test('reps only, weight only, time, distance', () => {
    expect(formatSet({ reps: 15, weight: null })).toBe('15 reps')
    expect(formatSet({ reps: null, weight: 80 })).toBe('80 kg')
    expect(formatSet({ time: 90 })).toBe('1:30')
    expect(formatSet({ distance: 40 })).toBe('40 m')
    expect(formatSet({ reps: 10, time: 30 })).toBe('10 reps 0:30')
  })

  test('a dash when nothing is set', () => {
    expect(formatSet({ exercise: 'Plank' })).toBe('—')
  })

  test('set type flags', () => {
    expect(formatSet({ reps: 8, set_type: 'warmup', weight: 60 })).toBe('8×60 kg (w)')
    expect(formatSet({ reps: 8, set_type: 'drop_set', weight: 60 })).toBe('8×60 kg (drop)')
    expect(formatSet({ reps: 8, set_type: 'failure', weight: 60 })).toBe('8×60 kg (f)')
    expect(formatSet({ reps: 8, set_type: 'normal', weight: 60 })).toBe('8×60 kg')
  })
})

describe('formatSets', () => {
  test('joins with a comma', () => {
    expect(
      formatSets([
        { reps: 8, set_type: 'warmup', weight: 60 },
        { reps: 8, weight: 80 },
      ]),
    ).toBe('8×60 kg (w), 8×80 kg')
    expect(formatSets([])).toBe('')
  })

  test('in lb, at one decimal', () => {
    expect(formatSets([{ reps: 8, weight: 81.6466 }, { weight: 20 }], 'lb')).toBe('8×180 lb, 44.1 lb')
  })

  test('in kg, a weight typed in lb shows at two decimals', () => {
    expect(formatSets([{ reps: 8, weight: 81.6466 }])).toBe('8×81.65 kg')
  })
})

describe('topSet', () => {
  test('the heaviest working set, more reps breaking a tie', () => {
    const sets = [
      { reps: 5, set_type: 'warmup', weight: 120 },
      { reps: 8, weight: 80 },
      { reps: 6, weight: 85 },
      { reps: 8, weight: 85 },
    ]
    expect(topSet(sets)).toBe(sets[3])
  })

  test('the most reps without weights', () => {
    const sets = [{ reps: 12 }, { reps: 15 }, { reps: 10 }]
    expect(topSet(sets)).toBe(sets[1])
  })

  test('the longest time without weights or reps', () => {
    const sets = [{ time: 30 }, { time: 60 }, { time: 45 }]
    expect(topSet(sets)).toBe(sets[1])
  })

  test('undefined with no working set', () => {
    expect(topSet([])).toBeUndefined()
    expect(topSet([{ reps: 8, set_type: 'warmup', weight: 60 }])).toBeUndefined()
    expect(topSet([{ reps: 8, set_type: ' Warmup ', weight: 60 }])).toBeUndefined()
    expect(topSet([{ exercise: 'x' }])).toBeUndefined()
  })
})

describe('measureSet', () => {
  const sets = [
    { reps: 1, weight: 100 },
    { reps: 10, weight: 90 },
    { reps: 12, set_type: 'warmup', weight: 95 },
    { time: 40 },
  ]

  test('e1rm picks the set with the highest Epley estimate', () => {
    expect(measureSet(sets, 'e1rm')).toBe(sets[1])
  })

  test('max_weight picks the top set', () => {
    expect(measureSet(sets, 'max_weight')).toBe(sets[0])
  })

  test('max_time picks the longest working set', () => {
    expect(measureSet(sets, 'max_time')).toBe(sets[3])
  })

  test('max_reps picks the working set with the most reps', () => {
    expect(measureSet(sets, 'max_reps')).toBe(sets[1])
  })

  test('undefined for measures that are not one set', () => {
    expect(measureSet(sets, 'volume')).toBeUndefined()
    expect(measureSet(sets, 'set_count')).toBeUndefined()
    expect(measureSet(sets, 'total_reps')).toBeUndefined()
  })
})

describe('defaultAggregation', () => {
  test('max for single-set measures, sum for totals', () => {
    expect(defaultAggregation('e1rm')).toBe('max')
    expect(defaultAggregation('max_weight')).toBe('max')
    expect(defaultAggregation('max_time')).toBe('max')
    expect(defaultAggregation('volume')).toBe('sum')
    expect(defaultAggregation('set_count')).toBe('sum')
    expect(defaultAggregation('max_reps')).toBe('max')
    expect(defaultAggregation('total_reps')).toBe('sum')
  })
})

describe('measureGoalLabel', () => {
  const goal = { activity_type: 'strength_training', measure: 'e1rm' as const }

  test('the exercise when the goal is on one', () => {
    expect(measureGoalLabel({ ...goal, filter_value: 'Bench Press' })).toBe('Bench Press · Best e1RM')
  })

  test("the muscle group's display name when the goal is on one", () => {
    expect(
      measureGoalLabel({
        activity_type: 'strength_training',
        filter_field: 'sets.exercise.muscle_group',
        filter_value: 'chest',
        measure: 'set_count',
      }),
    ).toBe('Chest · Sets')
  })

  test('the display name, else the given type name, else the type', () => {
    expect(measureGoalLabel({ ...goal, activity_type_name: 'Strength' })).toBe('Strength · Best e1RM')
    expect(measureGoalLabel(goal, 'Strength training')).toBe('Strength training · Best e1RM')
    expect(measureGoalLabel({ ...goal, measure: 'volume' })).toBe('strength_training · Volume')
  })
})

describe('measureOptions', () => {
  test('every measure with its label, in the order measures are declared', () => {
    const options = measureOptions()
    expect(options.map((o) => o.value)).toEqual([
      'volume',
      'e1rm',
      'max_weight',
      'set_count',
      'max_time',
      'total_reps',
      'max_reps',
    ])
    expect(options[1]).toEqual({ label: 'Best e1RM', value: 'e1rm' })
  })
})

const strength: { name: string; data_schema?: DataSchemaDefinition } = {
  data_schema: {
    fields: [
      { name: 'program', type: 'string' },
      {
        item_fields: [
          { name: 'reps', type: 'number' },
          { is_categorical: true, label: 'Exercise', name: 'exercise', type: 'string' },
        ],
        name: 'sets',
        type: 'list',
      },
    ],
  },
  name: 'strength_training',
}
const coffee = { data_schema: { fields: [{ name: 'cups', type: 'number' as const }] }, name: 'coffee' }
const plain = { data_schema: undefined, name: 'walk' }

describe('measurableTypes', () => {
  test('only the types with a list field', () => {
    expect(measurableTypes([coffee, strength, plain])).toEqual([strength])
  })
})

describe('measureFilter', () => {
  test('the first categorical item field, with its path and label', () => {
    expect(measureFilter(strength)).toEqual({ label: 'Exercise', path: 'sets.exercise' })
    expect(measureFilterPath(strength)).toBe('sets.exercise')
  })

  test('undefined without one', () => {
    expect(measureFilter(coffee)).toBeUndefined()
    expect(measureFilterPath(undefined)).toBeUndefined()
  })
})

describe('trendParts', () => {
  test('shows e1RM and volume rising with an arrow', () => {
    expect(
      trendParts([
        { after: 296, before: 250, measure: 'volume' },
        { after: 15.2, before: 12.2, measure: 'e1rm' },
        { after: 12, before: 10, measure: 'max_weight' },
      ]),
    ).toEqual(['e1RM 12.2 kg ↗ 15.2 kg', 'volume 250 kg ↗ 296 kg'])
  })

  test('a held trend shows just its value', () => {
    expect(
      trendParts([
        { after: 1200, before: 1100, measure: 'volume' },
        { after: 15.8, before: 15.8, measure: 'e1rm' },
      ]),
    ).toEqual(['e1RM 15.8 kg', `volume 1${THIN}100 kg ↗ 1${THIN}200 kg`])
  })

  test('falls back to the longest hold, then the best set, when there is no weight', () => {
    expect(trendParts([{ after: 60, before: 45, measure: 'max_time' }])).toEqual(['hold 0:45 ↗ 1:00'])
    expect(
      trendParts([
        { after: 2, before: 1, measure: 'set_count' },
        { after: 12, before: 12, measure: 'max_reps' },
      ]),
    ).toEqual(['best set 12 reps'])
  })

  test('follows the unit', () => {
    expect(
      trendParts(
        [
          { after: 1000, before: 500, measure: 'volume' },
          { after: 100, before: 100, measure: 'e1rm' },
        ],
        'lb',
      ),
    ).toEqual(['e1RM 220.5 lb', `volume 1${THIN}102 lb ↗ 2${THIN}205 lb`])
  })

  test('is undefined the first time, or with nothing to show', () => {
    expect(
      trendParts([
        { after: 296, measure: 'volume' },
        { after: 15.2, measure: 'e1rm' },
      ]),
    ).toBeUndefined()
    expect(trendParts([{ after: 3, before: 2, measure: 'set_count' }])).toBeUndefined()
  })
})

describe('formatSetCount', () => {
  test('one decimal, a trailing .0 dropped', () => {
    expect(formatSetCount(4)).toBe('4')
    expect(formatSetCount(2.5)).toBe('2.5')
    expect(formatSetCount(0.33)).toBe('0.3')
  })

  test('rounds down, so a count short of a whole set never shows as one', () => {
    expect(formatSetCount(9.96)).toBe('9.9')
    expect(formatSetCount(1.75)).toBe('1.7')
    expect(formatSetCount(2.3)).toBe('2.3')
    expect(formatSetCount(10)).toBe('10')
  })
})

describe('formatOneDecimal', () => {
  test('rounds to one decimal, a trailing .0 dropped', () => {
    expect(formatOneDecimal(24.06)).toBe('24.1')
    expect(formatOneDecimal(9.96)).toBe('10')
    expect(formatOneDecimal(3)).toBe('3')
  })
})

describe('muscleGroupEntries', () => {
  test('each group with its set count and key, groups without a set count left out', () => {
    expect(
      muscleGroupEntries([
        { measures: { set_count: 4, volume: 1200 }, muscle_group: 'chest', name: 'Chest' },
        { measures: { set_count: 2.5 }, muscle_group: 'triceps', name: 'Triceps' },
        { measures: { volume: 10 }, muscle_group: 'calves', name: 'Calves' },
        { measures: { set_count: 1 }, muscle_group: null, name: 'Not in the catalogue' },
      ]),
    ).toEqual([
      { label: 'Chest 4', muscle_group: 'chest' },
      { label: 'Triceps 2.5', muscle_group: 'triceps' },
      { label: 'Not in the catalogue 1', muscle_group: null },
    ])
  })
})
