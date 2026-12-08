import {
  addCheckInFormBodySchema,
  checkInFormProblems,
  checkInTemplateSchema,
  isCheckInRoutine,
} from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { metricPointsFor } from './check-in-definitions.ts'
import { checkInTemplates, findCheckInTemplate } from './check-in-templates.ts'
import { metricTargetProblems } from './check-ins.ts'
import { getCatalogMetric, loadMetricCatalog } from './metric-catalog.ts'

describe('checkInTemplates', () => {
  test('are morning, mood and energy, the example routine, the WHO-5 and the mobility battery', () => {
    expect(checkInTemplates.map((template) => template.id)).toEqual([
      'morning',
      'mood_energy',
      'morning_supplements',
      'who_5',
      'mobility_battery',
    ])
  })

  test('the mobility battery logs each test to its catalogue metric, 0 included, in a unit it accepts', () => {
    const battery = findCheckInTemplate('mobility_battery')!
    expect(battery.questions.map((question) => [question.key, question.logs_to])).toEqual([
      ['knee_to_wall_left', { log_zero: true, metric: 'knee_to_wall_left' }],
      ['knee_to_wall_right', { log_zero: true, metric: 'knee_to_wall_right' }],
      ['sit_and_reach', { log_zero: true, metric: 'sit_and_reach' }],
      ['back_scratch_left', { log_zero: true, metric: 'back_scratch_left' }],
      ['back_scratch_right', { log_zero: true, metric: 'back_scratch_right' }],
      ['heel_to_buttock_left', { log_zero: true, metric: 'heel_to_buttock_left' }],
      ['heel_to_buttock_right', { log_zero: true, metric: 'heel_to_buttock_right' }],
      ['deep_squat', { log_zero: true, metric: 'deep_squat_score' }],
      ['notes', undefined],
    ])
    expect(battery.questions.every((question) => !question.required)).toBe(true)
    expect(battery.score).toBeNull()
    const catalog = loadMetricCatalog()
    for (const question of battery.questions) {
      const metric = question.logs_to?.metric
      if (metric !== undefined) expect(getCatalogMetric(catalog, metric)?.name).toBe(metric)
    }
    expect(metricTargetProblems(battery.questions, battery.score, [], catalog)).toEqual([])
  })

  test('the mobility battery logs a 0 and a negative value', () => {
    const battery = findCheckInTemplate('mobility_battery')!
    expect(
      metricPointsFor(battery.questions, null, {
        deep_squat: 'pain',
        heel_to_buttock_left: 0,
        sit_and_reach: -7.5,
      }),
    ).toEqual([
      { key: 'sit_and_reach', metric: 'sit_and_reach', unit: 'cm', value: -7.5 },
      { key: 'heel_to_buttock_left', metric: 'heel_to_buttock_left', unit: 'cm', value: 0 },
      { key: 'deep_squat', metric: 'deep_squat_score', value: 0 },
    ])
  })

  test('the WHO-5 keeps its source and licence, and scores 0 to 100', () => {
    const who5 = findCheckInTemplate('who_5')!
    expect(who5.source).toContain('World Health Organization')
    expect(who5.licence).toBe('CC BY-NC-SA 3.0 IGO; wording unchanged')
    expect(who5.questions.map((question) => question.key)).toEqual([
      'cheerful',
      'calm',
      'active',
      'rested',
      'interested',
    ])
    expect(who5.questions.every((question) => question.required && question.logs_to === undefined)).toBe(true)
    expect(who5.score).toEqual({
      factor: 4,
      metric: 'who_5',
      questions: ['cheerful', 'calm', 'active', 'rested', 'interested'],
    })
  })

  test('the example routine is a routine logging supplement activities', () => {
    const routine = findCheckInTemplate('morning_supplements')!
    expect(isCheckInRoutine(routine.questions)).toBe(true)
    expect(routine.questions.map((question) => question.logs_to?.activity_type)).toEqual([
      'supplement',
      'supplement',
    ])
  })

  test.each(checkInTemplates.map((template) => [template.id, template] as const))(
    '%s is a valid form with a source and a licence',
    (_id, template) => {
      expect(checkInTemplateSchema.parse(template)).toEqual(template)
      expect(checkInFormProblems(template.questions, template.score)).toEqual([])
      expect(
        addCheckInFormBodySchema.safeParse({ name: template.name, questions: template.questions }).success,
      ).toBe(true)
      expect(template.source).not.toBe('')
      expect(template.licence).not.toBe('')
    },
  )

  test('findCheckInTemplate is undefined for an unknown id', () => {
    expect(findCheckInTemplate('nope')).toBeUndefined()
  })
})
