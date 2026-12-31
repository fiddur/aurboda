import { describe, expect, test } from 'vitest'

import { goalFromHref, goalFromQuery, goalsHref } from './goalPrefill'

const ID = 'a0000001-0000-4000-8000-000000000001'

const queryOf = (href: string): Record<string, string> =>
  Object.fromEntries(new URLSearchParams(href.split('?')[1]))

describe('goalsHref', () => {
  test('an EMA trend goal with only the fields given', () => {
    expect(
      goalsHref({
        display_period: 'weekly',
        half_life_days: 15,
        new: 'trend',
        pattern: 'coffee',
        source_type: 'activity_type',
      }),
    ).toBe(
      '/goals?new=trend&source_type=activity_type&pattern=coffee&half_life_days=15&display_period=weekly',
    )
  })

  test('a measure trend goal carries the measure and its filter', () => {
    expect(
      queryOf(
        goalsHref({
          filter_field: 'sets.exercise',
          filter_value: 'Squat',
          half_life_days: 120,
          measure: 'e1rm',
          new: 'trend',
          pattern: 'strength_training',
          source_type: 'activity_type',
        }),
      ),
    ).toEqual({
      filter_field: 'sets.exercise',
      filter_value: 'Squat',
      half_life_days: '120',
      measure: 'e1rm',
      new: 'trend',
      pattern: 'strength_training',
      source_type: 'activity_type',
    })
  })

  test('a measure goal; a filter needs both parts', () => {
    expect(
      goalsHref({
        activity_type: 'strength_training',
        filter_value: 'Squat',
        measure: 'volume',
        new: 'measure',
      }),
    ).toBe('/goals?new=measure&activity_type=strength_training&measure=volume')
  })
})

describe('goalFromQuery', () => {
  test('an EMA trend goal with the defaults filled in and no target', () => {
    expect(goalFromQuery({ new: 'trend', pattern: 'coffee', source_type: 'activity_type' }, ID)).toEqual({
      display_period: 'monthly',
      goal_type: 'trend',
      half_life_days: 15,
      id: ID,
      pattern: 'coffee',
      source_type: 'activity_type',
    })
  })

  test('keeps a valid aggregation and display period, drops invalid ones', () => {
    expect(
      goalFromQuery(
        {
          aggregation: 'sum',
          display_period: 'weekly',
          half_life_days: '30',
          new: 'trend',
          pattern: 'weight',
          source_type: 'metric',
        },
        ID,
      ),
    ).toMatchObject({ aggregation: 'sum', display_period: 'weekly', half_life_days: 30 })
    const goal = goalFromQuery(
      {
        aggregation: 'max',
        display_period: 'yearly',
        new: 'trend',
        pattern: 'weight',
        source_type: 'metric',
      },
      ID,
    )
    expect(goal).not.toHaveProperty('aggregation')
    expect(goal).toMatchObject({ display_period: 'monthly' })
  })

  test('a measure trend goal round-trips from its href, 120 days by default', () => {
    const href = goalsHref({
      filter_field: 'sets.exercise',
      filter_value: 'Squat',
      measure: 'e1rm',
      new: 'trend',
      pattern: 'strength_training',
      source_type: 'activity_type',
    })
    expect(goalFromQuery(queryOf(href), ID)).toEqual({
      display_period: 'monthly',
      filter_field: 'sets.exercise',
      filter_value: 'Squat',
      goal_type: 'trend',
      half_life_days: 120,
      id: ID,
      measure: 'e1rm',
      pattern: 'strength_training',
      source_type: 'activity_type',
    })
  })

  test('an unknown measure leaves out the measure and its filter', () => {
    const goal = goalFromQuery(
      {
        filter_field: 'sets.exercise',
        filter_value: 'Squat',
        measure: 'bogus',
        new: 'trend',
        pattern: 'strength_training',
        source_type: 'activity_type',
      },
      ID,
    )
    expect(goal).not.toHaveProperty('measure')
    expect(goal).not.toHaveProperty('filter_field')
    expect(goal).toMatchObject({ half_life_days: 15 })
  })

  test('a measure goal with its default aggregation and window', () => {
    const href = goalsHref({
      activity_type: 'strength_training',
      filter_field: 'sets.exercise',
      filter_value: 'Squat',
      measure: 'e1rm',
      new: 'measure',
    })
    expect(goalFromQuery(queryOf(href), ID)).toEqual({
      activity_type: 'strength_training',
      aggregation: 'max',
      filter_field: 'sets.exercise',
      filter_value: 'Squat',
      goal_type: 'measure',
      id: ID,
      measure: 'e1rm',
      window: '30d',
    })
    expect(
      goalFromQuery({ activity_type: 'strength_training', measure: 'volume', new: 'measure' }, ID),
    ).toMatchObject({ aggregation: 'sum' })
  })

  test('a muscle-group goal keeps its filter, summed over a week', () => {
    const href = goalsHref({
      activity_type: 'strength_training',
      filter_field: 'sets.exercise.muscle_group',
      filter_value: 'chest',
      measure: 'set_count',
      new: 'measure',
    })
    expect(goalFromQuery(queryOf(href), ID)).toEqual({
      activity_type: 'strength_training',
      aggregation: 'sum',
      filter_field: 'sets.exercise.muscle_group',
      filter_value: 'chest',
      goal_type: 'measure',
      id: ID,
      measure: 'set_count',
      window: '7d',
    })
  })

  test('a muscle-group filter is dropped with a measure that is not summed, or a value that is not a group', () => {
    const query = {
      activity_type: 'strength_training',
      filter_field: 'sets.exercise.muscle_group',
      filter_value: 'chest',
      new: 'measure',
    }
    const withE1rm = goalFromQuery({ ...query, measure: 'e1rm' }, ID)
    expect(withE1rm).toMatchObject({ aggregation: 'max', window: '30d' })
    expect(withE1rm).not.toHaveProperty('filter_field')
    const notAGroup = goalFromQuery({ ...query, filter_value: 'chests', measure: 'set_count' }, ID)
    expect(notAGroup).toMatchObject({ window: '30d' })
    expect(notAGroup).not.toHaveProperty('filter_field')
  })

  test('a metric goal keeps its metric and window', () => {
    const href = goalsHref({ metric: 'steps', new: 'metric', window: '1d' })
    expect(href).toBe('/goals?metric=steps&new=metric&window=1d')
    expect(goalFromQuery(queryOf(href), ID)).toEqual({
      goal_type: 'metric',
      id: ID,
      metric: 'steps',
      window: '1d',
    })
  })

  test('a metric goal takes only a built-in metric, and 7 days for a missing or invalid window', () => {
    expect(goalFromQuery({ metric: 'my_metric', new: 'metric', window: '1d' }, ID)).toBeUndefined()
    expect(goalFromQuery({ metric: 'steps', new: 'metric', window: 'week' }, ID)).toMatchObject({
      window: '7d',
    })
    expect(goalFromQuery({ metric: 'steps', new: 'metric' }, ID)).toMatchObject({ window: '7d' })
  })

  test('nothing for anything else', () => {
    expect(goalFromQuery({}, ID)).toBeUndefined()
    expect(goalFromQuery({ new: 'metric' }, ID)).toBeUndefined()
    expect(goalFromQuery({ new: 'trend', pattern: 'coffee' }, ID)).toBeUndefined()
    expect(goalFromQuery({ new: 'trend', pattern: 'coffee', source_type: 'bogus' }, ID)).toBeUndefined()
    expect(goalFromQuery({ new: 'measure', activity_type: 'strength_training' }, ID)).toBeUndefined()
    expect(goalFromQuery({ measure: 'e1rm', new: 'measure' }, ID)).toBeUndefined()
  })
})

describe('goalFromHref', () => {
  test('the goal of a link made by goalsHref', () => {
    expect(
      goalFromHref(goalsHref({ metric: 'hr_zone_2_sec', new: 'metric', window: '7d' }), ID),
    ).toMatchObject({ goal_type: 'metric', id: ID, metric: 'hr_zone_2_sec' })
    expect(
      goalFromHref(goalsHref({ new: 'trend', pattern: 'a&b c', source_type: 'activity_type' }), ID),
    ).toMatchObject({ goal_type: 'trend', pattern: 'a&b c' })
  })

  test('nothing for a link without one', () => {
    expect(goalFromHref('/goals', ID)).toBeUndefined()
    expect(goalFromHref('/goals?history=g1', ID)).toBeUndefined()
  })
})
