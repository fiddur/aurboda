import { describe, expect, test } from 'vitest'

import {
  aggregationOptions,
  assessmentForm,
  buildSpec,
  changeSpec as apply,
  defaultUnit,
  emptySpecForm,
  improvementName,
  isScorable,
  type SpecForm,
  startingForm,
  startingMeasures,
  strengthScoreOptions,
  withKnownScore,
} from './spec-form'

const strength: SpecForm = { ...emptySpecForm, pattern: 'strength_training', source_type: 'activity_type' }

describe('defaultUnit', () => {
  test('the measure unit, and sets for a set count', () => {
    expect(defaultUnit('total_reps')).toBe('reps')
    expect(defaultUnit('max_weight')).toBe('kg')
    expect(defaultUnit('max_time')).toBe('s')
    expect(defaultUnit('set_count')).toBe('sets')
  })
})

describe('aggregationOptions', () => {
  const options = (form: SpecForm) => aggregationOptions(form).map((o) => o.value)

  test('sum or count without a measure', () => {
    expect(options(strength)).toEqual(['sum', 'count'])
    expect(options({ ...emptySpecForm, pattern: 'steps' })).toEqual(['sum', 'count'])
  })

  test('sum or the best single session with a measure', () => {
    expect(options({ ...strength, measure: 'max_reps' })).toEqual(['sum', 'max'])
  })

  test('an improvement for the strength scores, VO2 max and a record on one exercise', () => {
    expect(options({ ...emptySpecForm, pattern: 'strength_score_chest' })).toContain('pct_change')
    expect(options({ ...emptySpecForm, pattern: 'vo2_max' })).toContain('pct_change')
    const pushUps = { ...strength, filter_field: 'sets.exercise', filter_value: 'Push-ups' }
    expect(options({ ...pushUps, measure: 'max_reps' })).toContain('pct_change')
    expect(options({ ...pushUps, measure: 'total_reps' })).not.toContain('pct_change')
  })
})

describe('changeSpec', () => {
  test('choosing a measure sets its default aggregation and unit', () => {
    expect(apply(strength, { kind: 'measure', measure: 'max_reps' })).toMatchObject({
      aggregation: 'max',
      measure: 'max_reps',
      unit: 'reps',
    })
    expect(apply(strength, { kind: 'measure', measure: 'total_reps' })).toMatchObject({
      aggregation: 'sum',
      unit: 'reps',
    })
  })

  test('a unit the user typed is kept', () => {
    const typed = { ...strength, unit: 'push-ups' }
    expect(apply(typed, { kind: 'measure', measure: 'total_reps' }).unit).toBe('push-ups')
  })

  test('a unit filled in from the previous measure follows the new one', () => {
    const volume = apply(strength, { kind: 'measure', measure: 'volume' })
    expect(volume.unit).toBe('kg')
    expect(apply(volume, { kind: 'measure', measure: 'set_count' }).unit).toBe('sets')
  })

  test('clearing the measure restores sum, drops the filter and the filled-in unit', () => {
    const measured = apply(apply(strength, { kind: 'measure', measure: 'max_reps' }), {
      kind: 'filter',
      path: 'sets.exercise',
      value: 'Push-ups',
    })
    const cleared = apply(measured, { kind: 'measure', measure: undefined })
    expect(cleared).toMatchObject({ aggregation: 'sum', measure: undefined, unit: '' })
    expect(cleared.filter_field).toBeUndefined()
    expect(cleared.filter_value).toBeUndefined()
  })

  test('clearing the measure keeps a typed unit', () => {
    const measured = { ...apply(strength, { kind: 'measure', measure: 'max_reps' }), unit: 'push-ups' }
    expect(apply(measured, { kind: 'measure', measure: undefined }).unit).toBe('push-ups')
  })

  test('a filter value sets field and value; All clears both', () => {
    const measured = apply(strength, { kind: 'measure', measure: 'total_reps' })
    const filtered = apply(measured, { kind: 'filter', path: 'sets.exercise', value: 'Push-ups' })
    expect(filtered).toMatchObject({ filter_field: 'sets.exercise', filter_value: 'Push-ups' })
    const all = apply(filtered, { kind: 'filter', path: 'sets.exercise', value: '' })
    expect(all.filter_field).toBeUndefined()
    expect(all.filter_value).toBeUndefined()
  })

  test('changing the activity type clears measure and filter', () => {
    const measured = apply(apply(strength, { kind: 'measure', measure: 'max_reps' }), {
      kind: 'filter',
      path: 'sets.exercise',
      value: 'Push-ups',
    })
    const changed = apply(measured, { kind: 'pattern', pattern: 'running' })
    expect(changed).toMatchObject({ aggregation: 'sum', pattern: 'running', unit: '' })
    expect(changed.measure).toBeUndefined()
    expect(changed.filter_field).toBeUndefined()
    expect(changed.filter_value).toBeUndefined()
  })

  test('picking the same activity type again keeps the measure', () => {
    const measured = apply(strength, { kind: 'measure', measure: 'max_reps' })
    expect(apply(measured, { kind: 'pattern', pattern: 'strength_training' }).measure).toBe('max_reps')
  })

  test('changing the source type clears pattern, measure and filter', () => {
    const measured = apply(strength, { kind: 'measure', measure: 'max_reps' })
    const changed = apply(measured, { kind: 'source_type', source_type: 'metric' })
    expect(changed).toMatchObject({ aggregation: 'sum', pattern: '', source_type: 'metric' })
    expect(changed.measure).toBeUndefined()
  })

  test('without a measure, a source change keeps count', () => {
    const counted = { ...strength, aggregation: 'count' as const }
    expect(apply(counted, { kind: 'pattern', pattern: 'running' }).aggregation).toBe('count')
  })
})

describe('an improvement', () => {
  const score: SpecForm = { ...emptySpecForm, pattern: 'strength_score', unit: 'score' }
  const improving = apply(score, { aggregation: 'pct_change', kind: 'aggregation' })

  test('is in percent, and leaving it empties the unit of a metric', () => {
    expect(improving).toMatchObject({ aggregation: 'pct_change', unit: '%' })
    expect(apply(improving, { aggregation: 'sum', kind: 'aggregation' }).unit).toBe('')
  })

  test('leaving it brings back the unit of a measure', () => {
    const form = startingForm({ exercise: 'Bench Press', new: 'exercise' })
    expect(apply(form, { aggregation: 'max', kind: 'aggregation' })).toMatchObject({
      aggregation: 'max',
      unit: 'kg',
    })
  })

  test('stays between metrics it can score, and falls back to a sum on others', () => {
    expect(apply(improving, { kind: 'pattern', pattern: 'vo2_max' })).toMatchObject({
      aggregation: 'pct_change',
      unit: '%',
    })
    expect(apply(improving, { kind: 'pattern', pattern: 'steps' })).toMatchObject({
      aggregation: 'sum',
      unit: '',
    })
    expect(apply(improving, { kind: 'source_type', source_type: 'activity_type' })).toMatchObject({
      aggregation: 'sum',
      unit: '',
    })
  })

  test('needs its exercise', () => {
    const form = startingForm({ exercise: 'Bench Press', measure: 'max_reps', new: 'exercise' })
    expect(apply(form, { kind: 'filter', path: 'sets.exercise', value: 'Squat' }).aggregation).toBe(
      'pct_change',
    )
    expect(apply(form, { kind: 'filter', path: 'sets.exercise', value: '' })).toMatchObject({
      aggregation: 'max',
      unit: 'reps',
    })
  })
})

describe('startingForm', () => {
  test('the strength score, or one of a muscle group', () => {
    expect(startingForm({ new: 'strength' })).toEqual({
      aggregation: 'pct_change',
      pattern: 'strength_score',
      source_type: 'metric',
      unit: '%',
    })
    expect(startingForm({ group: 'chest', new: 'strength' }).pattern).toBe('strength_score_chest')
  })

  test('an exercise, by its best e1RM until another measure is chosen', () => {
    expect(startingForm({ exercise: 'Bench Press', new: 'exercise' })).toEqual({
      aggregation: 'pct_change',
      filter_field: 'sets.exercise',
      filter_value: 'Bench Press',
      measure: 'e1rm',
      pattern: 'strength_training',
      source_type: 'activity_type',
      unit: '%',
    })
  })

  test('without its exercise it is no improvement yet', () => {
    const form = startingForm({ new: 'exercise' })
    expect(form.filter_field).toBeUndefined()
    expect(withKnownScore(form)).toMatchObject({ aggregation: 'max', unit: 'kg' })
  })
})

describe('startingMeasures', () => {
  test('all three before the exercise is known, else those it has a record in', () => {
    expect(startingMeasures([], undefined)).toEqual(['e1rm', 'max_reps', 'max_time'])
    expect(startingMeasures(['max_time'], 'e1rm')).toEqual(['max_time'])
    expect(startingMeasures(['max_reps'], 'e1rm')).toEqual(['max_reps'])
    expect(startingMeasures(['e1rm', 'max_weight', 'max_reps'], 'e1rm')).toEqual(['e1rm', 'max_reps'])
  })

  test('keeps the max weight a link came with', () => {
    expect(startingMeasures(['e1rm', 'max_weight'], 'max_weight')).toEqual(['e1rm', 'max_weight'])
  })
})

describe('an assessment', () => {
  const card = {
    areas: [
      {
        id: 'a',
        name: 'A',
        rows: [
          {
            better: 'higher' as const,
            id: 'vo2',
            name: 'VO2 max',
            reference: { value: 50 },
            source: { metric: 'vo2_max', pick: 'latest' as const, type: 'metric' as const },
            window_months: 12,
          },
        ],
      },
    ],
    name: 'Our tests',
  }

  test('waits for its scorecard, then carries it into the spec and lends the challenge its name', () => {
    const waiting = startingForm({ new: 'assessment' })
    expect(isScorable(waiting)).toBe(false)
    expect(improvementName(waiting)).toBe('')

    const form = assessmentForm(card)
    expect(isScorable(form)).toBe(true)
    expect(improvementName(form)).toBe('Our tests')
    expect(buildSpec(form, 'auto')).toEqual({
      aggregation: 'change',
      bucket_size: 'auto',
      pattern: 'scorecard',
      scorecard: card,
      source_type: 'scorecard',
      unit: 'points',
    })
  })

  test('is not created on a card without a level to reach', () => {
    expect(isScorable(assessmentForm({ ...card, areas: [] }))).toBe(false)
  })

  test('leaves nothing behind in a custom challenge', () => {
    expect(withKnownScore(assessmentForm(card))).toEqual(emptySpecForm)
  })
})

describe('improvementName', () => {
  test('names what improves', () => {
    expect(improvementName(startingForm({ new: 'strength' }))).toBe('Strength improvement')
    expect(improvementName(startingForm({ group: 'chest', new: 'strength' }))).toBe(
      'Chest strength improvement',
    )
    expect(improvementName(startingForm({ exercise: 'Bench Press', new: 'exercise' }))).toBe(
      'Bench Press improvement',
    )
  })

  test('is empty while nothing is chosen, and for other challenges', () => {
    expect(improvementName(startingForm({ new: 'exercise' }))).toBe('')
    expect(improvementName({ ...emptySpecForm, pattern: 'strength_score' })).toBe('')
  })
})

test('strengthScoreOptions: the overall score first, then each group', () => {
  expect(strengthScoreOptions[0]).toEqual({
    group: undefined,
    label: 'Strength Score',
    value: 'strength_score',
  })
  expect(strengthScoreOptions[1]).toMatchObject({ group: 'chest', value: 'strength_score_chest' })
})

describe('buildSpec', () => {
  test('carries the measure fields only when set', () => {
    expect(buildSpec({ ...strength, pattern: ' running ', unit: ' hours ' }, 'auto')).toEqual({
      aggregation: 'sum',
      bucket_size: 'auto',
      pattern: 'running',
      source_type: 'activity_type',
      unit: 'hours',
    })
  })

  test('with a measure and a filter', () => {
    const form = apply(apply(strength, { kind: 'measure', measure: 'max_reps' }), {
      kind: 'filter',
      path: 'sets.exercise',
      value: 'Push-ups',
    })
    expect(buildSpec(form, '1w')).toEqual({
      aggregation: 'max',
      bucket_size: '1w',
      filter_field: 'sets.exercise',
      filter_value: 'Push-ups',
      measure: 'max_reps',
      pattern: 'strength_training',
      source_type: 'activity_type',
      unit: 'reps',
    })
  })
})
