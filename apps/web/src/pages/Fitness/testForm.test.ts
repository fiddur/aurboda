import type { ScorecardRow } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  canSave,
  defaultRemindDaysOf,
  emptyForm,
  formErrors,
  formOf,
  levelUnit,
  rowOf,
  sideLabel,
  sourceOptions,
  type TestForm,
  withBySex,
  withSource,
  withTemplateLevels,
} from './testForm'

const best = (metric: string) => ({ metric, pick: 'best' as const, type: 'metric' as const })
const latest = (metric: string) => ({ metric, pick: 'latest' as const, type: 'metric' as const })
const record = (measure: 'e1rm' | 'max_time' | 'max_reps', exercise_key: string) => ({
  exercise_key,
  measure,
  type: 'record' as const,
})
const row = (r: Omit<ScorecardRow, 'better' | 'window_months'> & Partial<ScorecardRow>): ScorecardRow => ({
  better: 'higher',
  window_months: 12,
  ...r,
})

/** The thirteen rows of the backend's `galpin` template, as `GET /scorecard-templates` sends them. */
const GALPIN_ROWS: ScorecardRow[] = [
  row({
    id: 'broad_jump',
    name: 'Broad jump',
    reference: { per: 'height', value: 1 },
    source: best('broad_jump'),
  }),
  row({
    id: 'vertical_jump',
    name: 'Vertical jump',
    reference: { female: 52, male: 61 },
    source: best('vertical_jump'),
  }),
  row({
    id: 'grip_strength',
    minimum: { male: 40 },
    name: 'Grip strength',
    paired_source: best('grip_strength_right'),
    reference: { female: 35, male: 60 },
    source: best('grip_strength_left'),
  }),
  row({
    id: 'dead_hang',
    minimum: { value: 30 },
    name: 'Dead hang',
    reference: { value: 60 },
    source: record('max_time', 'dead_hang'),
  }),
  row({
    id: 'leg_extension',
    name: 'Leg extension',
    reference: { per: 'bodyweight', value: 1 },
    source: record('e1rm', 'seated_leg_extension_machine'),
  }),
  row({
    id: 'goblet_squat_hold',
    name: 'Goblet squat hold at half bodyweight',
    reference: { value: 45 },
    source: record('max_time', 'goblet_squat_hold'),
  }),
  row({
    id: 'ffmi',
    name: 'Fat-free mass index',
    reference: { female: 18, male: 20 },
    source: latest('ffmi_normalized'),
  }),
  row({
    id: 'push_ups',
    minimum: { male: 10 },
    name: 'Push-ups',
    reference: { female: 15, male: 25 },
    source: record('max_reps', 'push_up'),
  }),
  row({
    id: 'front_plank',
    name: 'Front plank',
    reference: { value: 60 },
    source: record('max_time', 'plank'),
  }),
  row({
    id: 'side_plank',
    name: 'Side plank',
    reference: { value: 45 },
    source: record('max_time', 'side_bridge'),
  }),
  row({
    id: 'heart_rate_recovery',
    name: 'Heart rate recovery, 1 min',
    reference: { value: 30 },
    source: latest('heart_rate_recovery'),
  }),
  row({
    id: 'vo2_max',
    minimum: { male: 35 },
    name: 'VO2 max',
    reference: { female: 30, male: 50 },
    source: latest('vo2_max'),
  }),
  row({
    better: 'lower',
    id: 'resting_heart_rate',
    name: 'Resting heart rate',
    reference: { value: 60 },
    source: latest('resting_heart_rate'),
    zero_at: 100,
  }),
  row({
    id: 'sit_and_reach',
    minimum: { female: -4, male: -10.5 },
    name: 'Sit and reach',
    reference: { female: 5, male: -1.5 },
    source: latest('sit_and_reach'),
    zero_at: -26,
  }),
  row({
    better: 'lower',
    id: 'heel_to_buttock',
    name: 'Heel to buttock',
    paired_source: latest('heel_to_buttock_right'),
    source: latest('heel_to_buttock_left'),
  }),
]

const metricForm = (overrides: Partial<TestForm> = {}): TestForm => ({
  ...emptyForm(),
  left: { ...emptyForm().left, metric: 'vo2_max' },
  name: 'VO2 max',
  ...overrides,
})

describe('form and row', () => {
  test.each(GALPIN_ROWS.map((r) => [r.id, r] as const))('%s round-trips unchanged', (_id, r) => {
    expect(rowOf(formOf(r), r.id)).toEqual(r)
    expect(formErrors(formOf(r))).toEqual({})
  })

  test('a metric with chosen sources and a paired side shares the pick and sources', () => {
    const r = row({
      id: 'g',
      name: 'Grip',
      paired_source: { metric: 'grip_strength_right', pick: 'best', sources: ['garmin'], type: 'metric' },
      source: { metric: 'grip_strength_left', pick: 'best', sources: ['garmin'], type: 'metric' },
      window_months: 6,
    })
    expect(rowOf(formOf(r), 'g')).toEqual(r)
  })

  test('a record by a logged name, left and right, levels by sex per bodyweight with a zero point', () => {
    const r = row({
      id: 'h',
      minimum: { female: 0.5, per: 'bodyweight' },
      name: 'One-arm hang',
      paired_source: { exercise_name: 'Hang right', measure: 'max_weight', type: 'record' },
      reference: { female: 1, male: 1.2, per: 'bodyweight' },
      source: { exercise_name: 'Hang left', measure: 'max_weight', type: 'record' },
      zero_at: 0.2,
    })
    const form = formOf(r)
    expect(form.left.use_name).toBe(true)
    expect(form.by_sex).toBe(true)
    expect(form.per).toBe('bodyweight')
    expect(rowOf(form, 'h')).toEqual(r)
  })

  test('a record is always higher is better', () => {
    const form = { ...formOf(GALPIN_ROWS[3]), better: 'lower' as const }
    expect(rowOf(form, 'x').better).toBe('higher')
  })

  test('empty levels, zero point, sources and the right side are left out', () => {
    const r = rowOf(metricForm({ right: { ...emptyForm().right, metric: 'weight' } }), 'v')
    expect(r).toEqual({
      better: 'higher',
      id: 'v',
      name: 'VO2 max',
      source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
      window_months: 12,
    })
  })

  test('the name is trimmed and a decimal comma is read', () => {
    const r = rowOf(
      metricForm({ name: '  VO2  ', reference: { female: '', male: '', value: '42,5' }, zero_at: '1,5' }),
      'v',
    )
    expect(r.name).toBe('VO2')
    expect(r.reference).toEqual({ value: 42.5 })
    expect(r.zero_at).toBe(1.5)
  })

  test('by sex with one of the two filled leaves the other sex without a level', () => {
    const form = metricForm({ by_sex: true, reference: { female: '', male: '50', value: '' } })
    expect(formErrors(form)).toEqual({})
    expect(rowOf(form, 'v').reference).toEqual({ male: 50 })
  })

  test('by sex, the plain value is kept as the fallback for no sex set', () => {
    const form = metricForm({ by_sex: true, reference: { female: '40', male: '50', value: '45' } })
    expect(rowOf(form, 'v').reference).toEqual({ female: 40, male: 50, value: 45 })
  })

  test('by sex with only the no-sex-set fallback filled keeps it', () => {
    const form = metricForm({ by_sex: true, reference: { female: '', male: '', value: '45' } })
    expect(formErrors(form)).toEqual({})
    expect(rowOf(form, 'v').reference).toEqual({ value: 45 })
  })

  test('a plain level opened by sex shows in both and as the no-sex-set fallback', () => {
    const form = formOf(
      row({ id: 'x', minimum: { value: 5 }, name: 'X', reference: { male: 10 }, source: latest('vo2_max') }),
    )
    expect(form.minimum).toEqual({ female: '5', male: '5', value: '5' })
  })

  test('a plain level opened by sex and saved untouched keeps its value for no sex set', () => {
    const r = row({
      id: 'x',
      minimum: { value: 5 },
      name: 'X',
      reference: { male: 10 },
      source: latest('vo2_max'),
    })
    expect(rowOf(formOf(r), 'x').minimum).toEqual({ female: 5, male: 5, value: 5 })
  })

  test('a value beside levels by sex survives form to row unchanged', () => {
    const r = row({
      id: 'x',
      minimum: { female: 20, male: 25, per: 'bodyweight', value: 22 },
      name: 'X',
      reference: { female: 40, male: 50, per: 'bodyweight', value: 45 },
      source: latest('vo2_max'),
    })
    expect(rowOf(formOf(r), 'x')).toEqual(r)
  })

  test('a row edited from by sex to a single value ends with only value', () => {
    const r = row({
      id: 'x',
      name: 'X',
      reference: { female: 40, male: 50, value: 45 },
      source: latest('vo2_max'),
    })
    expect(rowOf(withBySex(formOf(r), false), 'x').reference).toEqual({ value: 45 })
    const typed = { ...withBySex(formOf(r), false), reference: { female: '40', male: '50', value: '48' } }
    expect(rowOf(typed, 'x').reference).toEqual({ value: 48 })
  })
})

describe('withBySex', () => {
  test('carries the number over each way', () => {
    const on = withBySex(metricForm({ reference: { female: '', male: '', value: '50' } }), true)
    expect(on.reference).toEqual({ female: '50', male: '50', value: '' })
    const off = withBySex(
      metricForm({ by_sex: true, reference: { female: '30', male: '', value: '' } }),
      false,
    )
    expect(off.reference).toEqual({ female: '', male: '', value: '30' })
    expect(rowOf(off, 'v').reference).toEqual({ value: 30 })
  })
})

describe('withTemplateLevels', () => {
  test('takes the template test levels, zero point, better and window and keeps the source', () => {
    const form = metricForm({
      name: 'Mine',
      reference: { female: '', male: '', value: '70' },
      window_months: '3',
    })
    const reset = withTemplateLevels(form, GALPIN_ROWS[12])
    expect(reset.name).toBe('Mine')
    expect(reset.left.metric).toBe('vo2_max')
    expect(rowOf(reset, 'r')).toMatchObject({
      better: 'lower',
      reference: { value: 60 },
      window_months: 12,
      zero_at: 100,
    })
  })
})

describe('sources', () => {
  test('seen and chosen sources, sorted, each once', () => {
    expect(sourceOptions(['oura', 'garmin'], ['manual', 'garmin'])).toEqual(['garmin', 'manual', 'oura'])
  })

  test('check and uncheck', () => {
    expect(withSource(['a'], 'b', true)).toEqual(['a', 'b'])
    expect(withSource(['a', 'b'], 'a', false)).toEqual(['b'])
    expect(withSource(['a'], 'a', true)).toEqual(['a'])
  })
})

describe('formErrors', () => {
  test('a valid form has none', () => {
    expect(formErrors(metricForm())).toEqual({})
    expect(canSave(metricForm())).toBe(true)
  })

  test('the name is required', () => {
    expect(formErrors(metricForm({ name: '  ' }))).toEqual({ name: 'Give the test a name.' })
    expect(canSave(metricForm({ name: '' }))).toBe(false)
  })

  test('a metric is required, and not the fitness score', () => {
    expect(formErrors(metricForm({ left: emptyForm().left })).left).toBe('Choose a metric.')
    expect(formErrors(metricForm({ left: { ...emptyForm().left, metric: 'fitness_score' } })).left).toBe(
      'A test cannot read the fitness score itself.',
    )
  })

  test('an exercise is required, from the catalogue or by name', () => {
    const rec = metricForm({ kind: 'record', left: emptyForm().left })
    expect(formErrors(rec).left).toBe('Choose an exercise.')
    expect(formErrors({ ...rec, left: { ...rec.left, use_name: true, exercise_name: ' ' } }).left).toBe(
      'Type the exercise name.',
    )
    expect(formErrors({ ...rec, left: { ...rec.left, exercise_key: 'push_up' } })).toEqual({})
  })

  test('both sides when left and right is on', () => {
    expect(formErrors(metricForm({ paired: true })).right).toBe('Choose a metric.')
    expect(formErrors(metricForm({ paired: false })).right).toBeUndefined()
  })

  test('months a whole number from 1 to 60', () => {
    for (const months of ['0', '61', '1.5', 'x', '']) {
      expect(formErrors(metricForm({ window_months: months })).window_months).toBe(
        'A whole number of months, 1 to 60.',
      )
    }
    expect(formErrors(metricForm({ window_months: '60' })).window_months).toBeUndefined()
  })

  test('every filled level input a number', () => {
    expect(formErrors(metricForm({ reference: { female: '', male: '', value: 'abc' } })).reference).toBe(
      'Type a number.',
    )
    expect(
      formErrors(metricForm({ by_sex: true, minimum: { female: '1,5', male: 'x', value: '' } })).minimum,
    ).toBe('Type a number.')
    expect(
      formErrors(metricForm({ by_sex: true, minimum: { female: '1,5', male: '', value: '2' } })),
    ).toEqual({})
  })

  test('by sex, the no-sex-set fallback must be a number too', () => {
    expect(
      formErrors(metricForm({ by_sex: true, reference: { female: '40', male: '50', value: 'abc' } }))
        .reference,
    ).toBe('Type a number.')
  })

  test('0 points at a number, on the worse side of every fixed 100 points level', () => {
    const ref = { female: '', male: '', value: '60' }
    const below = 'Must be below the 100 points level.'
    const above = 'Must be above the 100 points level.'
    expect(formErrors(metricForm({ zero_at: 'x' })).zero_at).toBe('Type a number.')
    expect(formErrors(metricForm({ reference: ref, zero_at: '60' })).zero_at).toBe(below)
    expect(formErrors(metricForm({ reference: ref, zero_at: '100' })).zero_at).toBe(below)
    expect(formErrors(metricForm({ reference: ref, zero_at: '10' })).zero_at).toBeUndefined()
    expect(formErrors(metricForm({ better: 'lower', reference: ref, zero_at: '60' })).zero_at).toBe(above)
    expect(formErrors(metricForm({ better: 'lower', reference: ref, zero_at: '10' })).zero_at).toBe(above)
    expect(
      formErrors(metricForm({ better: 'lower', reference: ref, zero_at: '100' })).zero_at,
    ).toBeUndefined()
    expect(formErrors(metricForm({ per: 'height', reference: ref, zero_at: '100' })).zero_at).toBeUndefined()
    expect(formErrors(metricForm({ zero_at: '5' })).zero_at).toBeUndefined()
  })

  test('by sex, 0 points at is checked against every filled level', () => {
    const ref = { female: '15', male: '25', value: '' }
    expect(formErrors(metricForm({ by_sex: true, reference: ref, zero_at: '20' })).zero_at).toBe(
      'Must be below the 100 points level.',
    )
    expect(formErrors(metricForm({ by_sex: true, reference: ref, zero_at: '5' })).zero_at).toBeUndefined()
  })

  test('a record is higher is better for 0 points at, whatever Better is holds', () => {
    const rec = metricForm({
      better: 'lower',
      kind: 'record',
      left: { ...emptyForm().left, exercise_key: 'plank' },
      reference: { female: '', male: '', value: '60' },
      zero_at: '100',
    })
    expect(formErrors(rec).zero_at).toBe('Must be below the 100 points level.')
  })
})

describe('levelUnit', () => {
  test('the unit for a fixed number only', () => {
    expect(levelUnit({ per: 'none' }, 'sec')).toBe('s')
    expect(levelUnit({ per: 'none' }, 'cm')).toBe('cm')
    expect(levelUnit({ per: 'none' }, undefined)).toBeNull()
    expect(levelUnit({ per: 'height' }, 'cm')).toBeNull()
    expect(levelUnit({ per: 'bodyweight' }, 'kg')).toBeNull()
  })
})

describe('sideLabel', () => {
  test('left and right for a paired test, else the kind', () => {
    expect(sideLabel({ kind: 'metric', paired: true }, 'left')).toBe('Left')
    expect(sideLabel({ kind: 'record', paired: true }, 'right')).toBe('Right')
    expect(sideLabel({ kind: 'metric', paired: false }, 'left')).toBe('Metric')
    expect(sideLabel({ kind: 'record', paired: false }, 'left')).toBe('Exercise')
  })
})

describe('reminders', () => {
  test('a new form reminds with an empty lead, and the row leaves both out', () => {
    expect(emptyForm()).toMatchObject({ remind: true, remind_days_before: '' })
    const r = rowOf(metricForm(), 'v')
    expect('remind' in r).toBe(false)
    expect('remind_days_before' in r).toBe(false)
  })

  test('remind false and a stored lead round-trip; a row without a lead shows an empty field', () => {
    const off = row({ id: 'v', name: 'VO2', remind: false, source: latest('vo2_max') })
    expect(formOf(off)).toMatchObject({ remind: false, remind_days_before: '' })
    expect(rowOf(formOf(off), 'v')).toEqual(off)
    const custom = row({ id: 'v', name: 'VO2', remind_days_before: 14, source: latest('vo2_max') })
    expect(formOf(custom).remind_days_before).toBe('14')
    expect(rowOf(formOf(custom), 'v')).toEqual(custom)
  })

  test('a typed 30 is stored as typed', () => {
    expect(rowOf(metricForm({ remind_days_before: '30' }), 'v').remind_days_before).toBe(30)
  })

  test('an empty lead means the default for the window', () => {
    const form = metricForm({ remind_days_before: '', window_months: '1' })
    expect(formErrors(form)).toEqual({})
    expect('remind_days_before' in rowOf(form, 'v')).toBe(false)
  })

  test('the default an empty field means follows the window', () => {
    expect(defaultRemindDaysOf({ window_months: '1' })).toBe(7)
    expect(defaultRemindDaysOf({ window_months: '3' })).toBe(22)
    expect(defaultRemindDaysOf({ window_months: '12' })).toBe(30)
    expect(defaultRemindDaysOf({ window_months: 'x' })).toBe(30)
    expect(defaultRemindDaysOf({ window_months: '0' })).toBe(30)
  })

  test('the lead is a whole number of days, 1 to 180, shorter than the window', () => {
    for (const days of ['0', '181', '2.5', 'x']) {
      expect(formErrors(metricForm({ remind_days_before: days })).remind_days_before).toBe(
        'A whole number of days, 1 to 180.',
      )
    }
    expect(formErrors(metricForm({ remind_days_before: '180' }))).toEqual({})
    expect(formErrors(metricForm({ remind_days_before: '90', window_months: '3' })).remind_days_before).toBe(
      'Must be shorter than the window.',
    )
    expect(formErrors(metricForm({ remind_days_before: '89', window_months: '3' }))).toEqual({})
  })

  test('while reminders are off the lead is not checked, and one not valid or not shorter than the window is dropped', () => {
    expect(formErrors(metricForm({ remind: false, remind_days_before: '0' }))).toEqual({})
    expect(rowOf(metricForm({ remind: false, remind_days_before: '0' }), 'v')).not.toHaveProperty(
      'remind_days_before',
    )
    expect(
      rowOf(metricForm({ remind: false, remind_days_before: '40', window_months: '1' }), 'v'),
    ).not.toHaveProperty('remind_days_before')
    expect(rowOf(metricForm({ remind: false, remind_days_before: '20' }), 'v')).toMatchObject({
      remind: false,
      remind_days_before: 20,
    })
  })
})
