import { describe, expect, test } from 'vitest'

import {
  anchorOf,
  buildRepeat,
  customDraftOf,
  customFromPreset,
  emptyRepeatDraft,
  monthOnOptions,
  type RepeatDraft,
  repeatDraftOf,
  repeatOptions,
  staysDue,
} from './recurrence-editor'

const WEDNESDAY = '2026-12-09'
const LAST_WEDNESDAY = '2026-12-30'
const ALL = [1, 2, 3, 4, 5, 6, 7]

const repeat = (patch: Partial<RepeatDraft>, anchor = WEDNESDAY) =>
  buildRepeat({ ...emptyRepeatDraft(), ...patch }, anchor)

describe('anchorOf', () => {
  test('reads the weekday and its place in the month', () => {
    expect(anchorOf(WEDNESDAY)).toEqual({ day: 9, last: false, month: 12, nth: 2, weekday: 3 })
    expect(anchorOf(LAST_WEDNESDAY)).toEqual({ day: 30, last: true, month: 12, nth: 5, weekday: 3 })
    expect(anchorOf('2027-02-22')).toMatchObject({ last: true, nth: 4, weekday: 1 })
  })
})

describe('repeatOptions', () => {
  test('the presets fit the start date', () => {
    expect(repeatOptions(WEDNESDAY).map((option) => option.label)).toEqual([
      'Every day',
      'Every weekday (Mon to Fri)',
      'Weekly on Wednesday',
      'Every 2 weeks on Wednesday',
      'Monthly on day 9',
      'Monthly on the second Wednesday',
      'Yearly on 9 December',
      'Custom…',
    ])
    expect(repeatOptions(LAST_WEDNESDAY).map((option) => option.value)).toContain('monthly_last')
    expect(repeatOptions(LAST_WEDNESDAY).map((option) => option.value)).not.toContain('monthly_nth')
    expect(monthOnOptions('2027-02-22').map((option) => option.label)).toEqual([
      'On day 22',
      'On the fourth Monday',
      'On the last Monday',
    ])
  })
})

describe('buildRepeat', () => {
  test("each preset's rule, or plain weekdays", () => {
    expect(repeat({ repeat: 'daily' })).toEqual({ errors: [], weekdays: ALL })
    expect(repeat({ repeat: 'weekdays' })).toEqual({ errors: [], weekdays: [1, 2, 3, 4, 5] })
    expect(repeat({ repeat: 'weekly' })).toEqual({ errors: [], weekdays: [3] })
    const rules: [RepeatDraft['repeat'], string, string?][] = [
      ['every_2_weeks', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=WE'],
      ['monthly_day', 'FREQ=MONTHLY;BYMONTHDAY=9'],
      ['monthly_nth', 'FREQ=MONTHLY;BYDAY=2WE'],
      ['monthly_last', 'FREQ=MONTHLY;BYDAY=-1WE', LAST_WEDNESDAY],
      ['yearly', 'FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=9'],
    ]
    for (const [choice, rule, anchor] of rules) {
      expect(repeat({ repeat: choice }, anchor)).toEqual({ errors: [], recurrence: rule, weekdays: ALL })
    }
  })

  test('an end after some times makes a rule; an end date stays the end date', () => {
    expect(repeat({ count: '5', ends: 'after', repeat: 'daily' }).recurrence).toBe('FREQ=DAILY;COUNT=5')
    expect(repeat({ count: '5', ends: 'after', repeat: 'weekdays' }).recurrence).toBe(
      'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=5',
    )
    expect(repeat({ end_date: '2027-06-01', ends: 'on', repeat: 'monthly_day' })).toEqual({
      end_date: '2027-06-01',
      errors: [],
      recurrence: 'FREQ=MONTHLY;BYMONTHDAY=9',
      weekdays: ALL,
    })
    expect(repeat({ end_date: '2027-06-01', ends: 'never', repeat: 'daily' })).toEqual({
      errors: [],
      weekdays: ALL,
    })
  })

  test('custom repeats', () => {
    expect(repeat({ interval: '3', repeat: 'custom', unit: 'day' }).recurrence).toBe('FREQ=DAILY;INTERVAL=3')
    expect(repeat({ interval: '1', repeat: 'custom', unit: 'day' })).toEqual({ errors: [], weekdays: ALL })
    expect(repeat({ interval: '1', repeat: 'custom', unit: 'week', weekdays: [5, 1] })).toEqual({
      errors: [],
      weekdays: [1, 5],
    })
    expect(repeat({ interval: '2', repeat: 'custom', unit: 'week', weekdays: [5, 1] }).recurrence).toBe(
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR',
    )
    expect(repeat({ interval: '2', month_on: 'nth', repeat: 'custom', unit: 'month' }).recurrence).toBe(
      'FREQ=MONTHLY;INTERVAL=2;BYDAY=2WE',
    )
    expect(repeat({ interval: '2', repeat: 'custom', unit: 'year' }).recurrence).toBe(
      'FREQ=YEARLY;INTERVAL=2;BYMONTH=12;BYMONTHDAY=9',
    )
  })

  test('names the problems', () => {
    expect(repeat({ interval: '0', repeat: 'custom', unit: 'day' }).errors).toEqual([
      'Schedule: repeat every 1 to 999 days.',
    ])
    expect(repeat({ repeat: 'custom', unit: 'week', weekdays: [] }).errors).toEqual([
      'Schedule: pick at least one day.',
    ])
    expect(repeat({ count: 'x', ends: 'after', repeat: 'daily' }).errors).toEqual([
      'Schedule: end after 1 to 9999 times.',
    ])
    expect(repeat({ end_date: '', ends: 'on', repeat: 'daily' }).errors).toEqual([
      'Schedule: pick the end date.',
    ])
    expect(repeat({ repeat: 'monthly_nth' }, LAST_WEDNESDAY).errors).toEqual([
      'Schedule: pick a day of the month that fits the start date.',
    ])
  })
})

describe('repeatDraftOf', () => {
  const roundTrip = (
    recurrence: string | undefined,
    weekdays = ALL,
    anchor = WEDNESDAY,
    end_date?: string,
  ) => {
    const draft = repeatDraftOf({ end_date, recurrence, weekdays }, anchor)
    return { built: buildRepeat(draft, anchor), draft }
  }

  test('weekdays without a rule', () => {
    expect(roundTrip(undefined).draft.repeat).toBe('daily')
    expect(roundTrip(undefined, [1, 2, 3, 4, 5]).draft.repeat).toBe('weekdays')
    const days = roundTrip(undefined, [1, 3], WEDNESDAY, '2027-01-31')
    expect(days.draft).toMatchObject({
      ends: 'on',
      interval: '1',
      repeat: 'custom',
      unit: 'week',
      weekdays: [1, 3],
    })
    expect(days.built).toEqual({ end_date: '2027-01-31', errors: [], weekdays: [1, 3] })
  })

  test('a rule the fields can show comes back the same', () => {
    const rules: [string, RepeatDraft['repeat'], string?][] = [
      ['FREQ=WEEKLY;INTERVAL=2;BYDAY=WE', 'every_2_weeks'],
      ['FREQ=MONTHLY;BYMONTHDAY=9', 'monthly_day'],
      ['FREQ=MONTHLY;BYDAY=2WE', 'monthly_nth'],
      ['FREQ=MONTHLY;BYDAY=-1WE', 'monthly_last', LAST_WEDNESDAY],
      ['FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=9', 'yearly'],
      ['FREQ=DAILY;COUNT=5', 'daily'],
      ['FREQ=WEEKLY;BYDAY=WE;COUNT=3', 'weekly'],
      ['FREQ=DAILY;INTERVAL=3', 'custom'],
      ['FREQ=WEEKLY;INTERVAL=3;BYDAY=MO,FR', 'custom'],
      ['FREQ=MONTHLY;INTERVAL=2;BYDAY=2WE', 'custom'],
      ['FREQ=YEARLY;INTERVAL=2;BYMONTH=12;BYMONTHDAY=9', 'custom'],
    ]
    for (const [rule, choice, anchor] of rules) {
      const { built, draft } = roundTrip(rule, ALL, anchor)
      expect([rule, draft.repeat]).toEqual([rule, choice])
      expect(built.recurrence).toBe(rule)
    }
  })

  test('a rule the fields cannot show is kept as it is', () => {
    for (const rule of [
      'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
      'FREQ=MONTHLY;BYMONTHDAY=1,15',
      'FREQ=MONTHLY;BYMONTH=1;BYMONTHDAY=9',
      'FREQ=MONTHLY;BYMONTHDAY=1',
      'FREQ=DAILY;UNTIL=20270601',
      'FREQ=WEEKLY;INTERVAL=2',
      'FREQ=WEEKLY;BYDAY=WE',
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;WKST=SU',
    ]) {
      const { built, draft } = roundTrip(rule)
      expect([rule, draft.repeat]).toEqual([rule, 'rule'])
      expect(built).toEqual({ errors: [], recurrence: rule, weekdays: ALL })
    }
  })

  test('a count together with an end date is kept as it is', () => {
    expect(roundTrip('FREQ=DAILY;COUNT=5', ALL, WEDNESDAY, '2027-01-01').draft.repeat).toBe('rule')
  })
})

describe('staysDue', () => {
  test('for an every-N, monthly or yearly rule', () => {
    expect(staysDue(undefined)).toBe(false)
    expect(staysDue('FREQ=WEEKLY;BYDAY=MO')).toBe(false)
    expect(staysDue('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO')).toBe(true)
    expect(staysDue('FREQ=MONTHLY;BYMONTHDAY=1')).toBe(true)
  })
})

describe('customDraftOf', () => {
  test('starts a custom repeat from a kept rule', () => {
    const kept = repeatDraftOf(
      { recurrence: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;UNTIL=20270601', weekdays: ALL },
      WEDNESDAY,
    )
    expect(customDraftOf(kept)).toMatchObject({
      end_date: '2027-06-01',
      ends: 'on',
      interval: '2',
      repeat: 'custom',
      unit: 'week',
      weekdays: [1, 5],
    })
    const lastWorkday = repeatDraftOf(
      { recurrence: 'FREQ=MONTHLY;BYDAY=-1FR;BYSETPOS=-1;COUNT=4', weekdays: ALL },
      WEDNESDAY,
    )
    expect(customDraftOf(lastWorkday)).toMatchObject({
      count: '4',
      ends: 'after',
      month_on: 'last',
      unit: 'month',
    })
  })
})

describe('customFromPreset', () => {
  test('Custom… starts as the preset it was opened from', () => {
    const from = (choice: RepeatDraft['repeat']) => {
      const draft = { ...emptyRepeatDraft(), repeat: choice }
      const custom = customFromPreset(draft, WEDNESDAY)
      expect(custom.repeat).toBe('custom')
      return [buildRepeat(draft, WEDNESDAY), buildRepeat(custom, WEDNESDAY)]
    }
    for (const choice of [
      'daily',
      'weekdays',
      'weekly',
      'every_2_weeks',
      'monthly_day',
      'monthly_nth',
      'yearly',
    ] as const) {
      const [preset, custom] = from(choice)
      expect([choice, custom]).toEqual([choice, preset])
    }
  })
})
