import { describe, expect, test } from 'vitest'

import {
  firstOccurrence,
  isOccurrenceDate,
  nextOccurrenceAfter,
  occurrenceDates,
  occurrenceOnOrBefore,
  type RecurringSchedule,
} from './recurrence.ts'

const rule = (recurrence: string, start_date: string, end_date?: string): RecurringSchedule => ({
  end_date,
  recurrence,
  start_date,
})

describe('occurrenceDates', () => {
  test('every 2 weeks from the start date, on its weekday', () => {
    const fortnightly = rule('FREQ=WEEKLY;INTERVAL=2', '2026-12-07')
    expect(occurrenceDates(fortnightly, '2026-12-01', '2027-01-31')).toEqual([
      '2026-12-07',
      '2026-12-21',
      '2027-01-04',
      '2027-01-18',
    ])
  })

  test('the last Friday of the month', () => {
    expect(
      occurrenceDates(rule('FREQ=MONTHLY;BYDAY=-1FR', '2026-01-01'), '2026-01-01', '2026-04-30'),
    ).toEqual(['2026-01-30', '2026-02-27', '2026-03-27', '2026-04-24'])
  })

  test('the 31st is skipped in months without one', () => {
    expect(
      occurrenceDates(rule('FREQ=MONTHLY;BYMONTHDAY=31', '2026-01-01'), '2026-01-01', '2026-07-31'),
    ).toEqual(['2026-01-31', '2026-03-31', '2026-05-31', '2026-07-31'])
  })

  test('BYSETPOS picks among the days of a period', () => {
    const lastWorkday = rule('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', '2026-01-01')
    expect(occurrenceDates(lastWorkday, '2026-01-01', '2026-05-31')).toEqual([
      '2026-01-30',
      '2026-02-27',
      '2026-03-31',
      '2026-04-30',
      '2026-05-29',
    ])
  })

  test('COUNT ends the rule, counted from the start', () => {
    const six = rule('FREQ=MONTHLY;BYMONTHDAY=1;COUNT=3', '2026-01-01')
    expect(occurrenceDates(six, '2026-02-01', '2027-12-31')).toEqual(['2026-02-01', '2026-03-01'])
  })

  test('UNTIL is inclusive', () => {
    expect(
      occurrenceDates(rule('FREQ=DAILY;UNTIL=20260103', '2026-01-01'), '2025-12-01', '2026-01-31'),
    ).toEqual(['2026-01-01', '2026-01-02', '2026-01-03'])
  })

  test('end_date caps the rule, whichever ends first', () => {
    expect(
      occurrenceDates(
        rule('FREQ=DAILY;UNTIL=20260110', '2026-01-01', '2026-01-02'),
        '2026-01-01',
        '2026-01-31',
      ),
    ).toEqual(['2026-01-01', '2026-01-02'])
    expect(
      occurrenceDates(rule('FREQ=DAILY;COUNT=2', '2026-01-01', '2026-01-10'), '2026-01-01', '2026-01-31'),
    ).toEqual(['2026-01-01', '2026-01-02'])
  })

  test('a yearly date', () => {
    expect(
      occurrenceDates(rule('FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=14', '2026-01-01'), '2026-01-01', '2028-12-31'),
    ).toEqual(['2026-03-14', '2027-03-14', '2028-03-14'])
  })

  test('WKST decides which weeks a two-weekly rule on several weekdays takes', () => {
    const start = '2026-12-08'
    expect(
      occurrenceDates(rule('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU;WKST=MO', start), start, '2026-12-31'),
    ).toEqual(['2026-12-08', '2026-12-13', '2026-12-22', '2026-12-27'])
    expect(
      occurrenceDates(rule('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU;WKST=SU', start), start, '2026-12-31'),
    ).toEqual(['2026-12-08', '2026-12-20', '2026-12-22'])
  })

  test('nothing before the start date', () => {
    expect(occurrenceDates(rule('FREQ=DAILY', '2026-01-10'), '2026-01-01', '2026-01-09')).toEqual([])
  })
})

describe('single dates', () => {
  const fortnightly = rule('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO', '2026-12-07')

  test('isOccurrenceDate', () => {
    expect(isOccurrenceDate(fortnightly, '2026-12-07')).toBe(true)
    expect(isOccurrenceDate(fortnightly, '2026-12-14')).toBe(false)
    expect(isOccurrenceDate(fortnightly, '2026-12-21')).toBe(true)
    expect(isOccurrenceDate(fortnightly, '2026-11-23')).toBe(false)
  })

  test('nextOccurrenceAfter', () => {
    expect(nextOccurrenceAfter(fortnightly, '2026-12-07')).toBe('2026-12-21')
    expect(nextOccurrenceAfter(fortnightly, '2026-12-10')).toBe('2026-12-21')
    expect(nextOccurrenceAfter(fortnightly, '2026-11-01')).toBe('2026-12-07')
    expect(nextOccurrenceAfter(rule('FREQ=DAILY;COUNT=2', '2026-01-01'), '2026-01-02')).toBeNull()
    expect(nextOccurrenceAfter(rule('FREQ=DAILY', '2026-01-01', '2026-01-02'), '2026-01-02')).toBeNull()
  })

  test('occurrenceOnOrBefore', () => {
    expect(occurrenceOnOrBefore(fortnightly, '2026-12-07')).toBe('2026-12-07')
    expect(occurrenceOnOrBefore(fortnightly, '2026-12-20')).toBe('2026-12-07')
    expect(occurrenceOnOrBefore(fortnightly, '2026-12-06')).toBeNull()
    expect(occurrenceOnOrBefore(rule('FREQ=DAILY;COUNT=2', '2026-01-01'), '2026-03-01')).toBe('2026-01-02')
    expect(occurrenceOnOrBefore(rule('FREQ=DAILY', '2026-01-01', '2026-01-05'), '2026-03-01')).toBe(
      '2026-01-05',
    )
  })
})

describe('a rule that never occurs', () => {
  const neverRules = ['FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30', 'FREQ=MONTHLY;BYMONTH=4;BYMONTHDAY=31']

  test.each(neverRules)('%s has no occurrence, and no call throws', (recurrence) => {
    const never = rule(recurrence, '2026-01-01')
    expect(nextOccurrenceAfter(never, '2026-03-01')).toBeNull()
    expect(nextOccurrenceAfter(never, '2025-03-01')).toBeNull()
    expect(firstOccurrence(never)).toBeNull()
    expect(occurrenceOnOrBefore(never, '2030-03-01')).toBeNull()
    expect(occurrenceDates(never, '2026-01-01', '2030-01-01')).toEqual([])
    expect(isOccurrenceDate(never, '2026-03-01')).toBe(false)
  })

  test('firstOccurrence of a rule that does occur is its first day from the start', () => {
    expect(firstOccurrence(rule('FREQ=MONTHLY;BYMONTHDAY=31', '2026-02-01'))).toBe('2026-03-31')
    expect(firstOccurrence(rule('FREQ=DAILY', '2026-02-01'))).toBe('2026-02-01')
    expect(firstOccurrence(rule('FREQ=YEARLY;BYMONTH=6', '2026-01-01', '2026-03-01'))).toBeNull()
  })
})
