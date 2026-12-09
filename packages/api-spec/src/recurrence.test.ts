import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  canonicalRecurrence,
  describeRecurrence,
  describeSchedule,
  formatRecurrence,
  isSparseRecurrence,
  parseRecurrence,
  type RecurrenceParts,
} from './recurrence.ts'
import { scheduleSchema } from './schemas/schedules.ts'

const parts = (rule: string): RecurrenceParts => {
  const parsed = parseRecurrence(rule)
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.error)
  return parsed.parts
}

const error = (rule: string): string => {
  const parsed = parseRecurrence(rule)
  assert.ok(!parsed.ok, `${rule} should be rejected`)
  return parsed.error
}

const describe_ = (rule: string, startDate?: string): string => describeRecurrence(parts(rule), startDate)

describe('parseRecurrence', () => {
  it('reads every supported part', () => {
    assert.deepEqual(
      parts('FREQ=MONTHLY;INTERVAL=2;BYDAY=2TU,-1FR;BYMONTHDAY=1,-1;BYMONTH=3,1;BYSETPOS=1;WKST=SU;COUNT=6'),
      {
        by_day: [
          { ordinal: 2, weekday: 'TU' },
          { ordinal: -1, weekday: 'FR' },
        ],
        by_month: [1, 3],
        by_month_day: [-1, 1],
        by_set_pos: [1],
        count: 6,
        freq: 'MONTHLY',
        interval: 2,
        wkst: 'SU',
      },
    )
    assert.equal(parts('FREQ=DAILY;UNTIL=20270601').until, '2027-06-01')
    assert.deepEqual(parts('FREQ=WEEKLY;BYDAY=MO,WE').by_day, [{ weekday: 'MO' }, { weekday: 'WE' }])
    assert.deepEqual(parts('FREQ=YEARLY;BYDAY=20MO,-53SU').by_day, [
      { ordinal: 20, weekday: 'MO' },
      { ordinal: -53, weekday: 'SU' },
    ])
    assert.equal(parts('FREQ=WEEKLY').interval, 1)
  })

  it('reads lower case, a leading RRULE: and a trailing semicolon', () => {
    assert.equal(parts('rrule:freq=weekly;interval=2;byday=mo;').interval, 2)
    assert.equal(parts(' RRULE:FREQ=DAILY ').freq, 'DAILY')
  })

  const rejections: [string, RegExp][] = [
    ['', /empty/],
    ['RRULE:', /empty/],
    ['INTERVAL=2', /FREQ is required/],
    ['FREQ=HOURLY', /FREQ=HOURLY is not supported/],
    ['FREQ=MINUTELY', /FREQ=MINUTELY/],
    ['FREQ=SECONDLY', /FREQ=SECONDLY/],
    ['FREQ=FORTNIGHTLY', /FREQ must be/],
    ['FREQ=DAILY;BYHOUR=8', /BYHOUR/],
    ['FREQ=DAILY;BYMINUTE=0', /BYMINUTE/],
    ['FREQ=DAILY;BYSECOND=0', /BYSECOND/],
    ['FREQ=YEARLY;BYWEEKNO=20', /BYWEEKNO/],
    ['FREQ=YEARLY;BYYEARDAY=100', /BYYEARDAY/],
    ['FREQ=DAILY;FOO=1', /FOO is not a recurrence part/],
    ['FREQ=DAILY;FREQ=WEEKLY', /FREQ is given twice/],
    ['FREQ=DAILY;INTERVAL=', /INTERVAL has no value/],
    ['FREQ=DAILY;INTERVAL', /not a NAME=VALUE part/],
    ['FREQ=DAILY;;COUNT=2', /not a NAME=VALUE part/],
    ['DTSTART:20260101\nRRULE:FREQ=DAILY', /one RRULE line/],
    ['DTSTART=20260101;FREQ=DAILY', /DTSTART/],
    ['FREQ=DAILY;INTERVAL=0', /INTERVAL must be from 1 to 999/],
    ['FREQ=DAILY;INTERVAL=1000', /INTERVAL must be from 1 to 999/],
    ['FREQ=DAILY;INTERVAL=two', /INTERVAL must be a whole number/],
    ['FREQ=WEEKLY;BYDAY=XX', /BYDAY has "XX"/],
    ['FREQ=WEEKLY;BYDAY=MO,MO', /BYDAY repeats/],
    ['FREQ=WEEKLY;BYDAY=MO,', /BYDAY has an empty value/],
    ['FREQ=WEEKLY;BYDAY=2TU', /needs FREQ=MONTHLY or YEARLY/],
    ['FREQ=DAILY;BYDAY=-1FR', /needs FREQ=MONTHLY or YEARLY/],
    ['FREQ=MONTHLY;BYDAY=6TU', /ordinal must be from 1 to 5/],
    ['FREQ=MONTHLY;BYDAY=0TU', /ordinal/],
    ['FREQ=YEARLY;BYDAY=54MO', /ordinal must be from 1 to 53/],
    ['FREQ=MONTHLY;BYMONTHDAY=32', /BYMONTHDAY must be/],
    ['FREQ=MONTHLY;BYMONTHDAY=0', /BYMONTHDAY must be/],
    ['FREQ=WEEKLY;BYMONTHDAY=1', /BYMONTHDAY does not go with FREQ=WEEKLY/],
    ['FREQ=YEARLY;BYMONTH=13', /BYMONTH must be from 1 to 12/],
    ['FREQ=MONTHLY;BYSETPOS=1', /BYSETPOS needs another BY part/],
    ['FREQ=MONTHLY;BYDAY=MO;BYSETPOS=367', /BYSETPOS must be/],
    ['FREQ=WEEKLY;WKST=XX', /WKST must be a weekday/],
    ['FREQ=DAILY;COUNT=0', /COUNT must be from 1 to 9999/],
    ['FREQ=DAILY;COUNT=10000', /COUNT must be a whole number|COUNT must be from/],
    ['FREQ=DAILY;UNTIL=20270601T000000Z', /UNTIL must be a date \(YYYYMMDD\) without a time/],
    ['FREQ=DAILY;UNTIL=20270231', /UNTIL must be a date/],
    ['FREQ=DAILY;COUNT=2;UNTIL=20270601', /COUNT or UNTIL, not both/],
    ['FREQ=DAILY;EXDATE=20270601', /EXDATE/],
  ]
  for (const [rule, message] of rejections) {
    it(`rejects ${JSON.stringify(rule)}`, () => assert.match(error(rule), message))
  }
})

describe('formatRecurrence', () => {
  it('writes the canonical form, which reads back the same', () => {
    const rules: [string, string][] = [
      ['byday=fr,mo;freq=weekly;interval=1', 'FREQ=WEEKLY;BYDAY=MO,FR'],
      ['RRULE:FREQ=MONTHLY;BYDAY=+2TU', 'FREQ=MONTHLY;BYDAY=2TU'],
      ['UNTIL=20270601;FREQ=DAILY;INTERVAL=3', 'FREQ=DAILY;INTERVAL=3;UNTIL=20270601'],
      [
        'COUNT=6;WKST=SU;BYSETPOS=-1;BYMONTH=6,1;BYMONTHDAY=15,1;BYDAY=FR;FREQ=YEARLY',
        'FREQ=YEARLY;BYMONTH=1,6;BYMONTHDAY=1,15;BYDAY=FR;BYSETPOS=-1;WKST=SU;COUNT=6',
      ],
    ]
    for (const [rule, canonical] of rules) {
      assert.equal(canonicalRecurrence(rule), canonical)
      assert.equal(formatRecurrence(parts(canonical)), canonical)
    }
  })

  it('leaves an invalid rule as it is', () => {
    assert.equal(canonicalRecurrence('FREQ=HOURLY'), 'FREQ=HOURLY')
  })
})

describe('isSparseRecurrence', () => {
  it('is sparse for an interval above 1 or a monthly or yearly rule', () => {
    assert.equal(isSparseRecurrence(parts('FREQ=DAILY')), false)
    assert.equal(isSparseRecurrence(parts('FREQ=WEEKLY;BYDAY=MO')), false)
    assert.equal(isSparseRecurrence(parts('FREQ=DAILY;INTERVAL=2')), true)
    assert.equal(isSparseRecurrence(parts('FREQ=WEEKLY;INTERVAL=2')), true)
    assert.equal(isSparseRecurrence(parts('FREQ=MONTHLY')), true)
    assert.equal(isSparseRecurrence(parts('FREQ=YEARLY')), true)
  })
})

describe('describeRecurrence', () => {
  const cases: [string, string | undefined, string][] = [
    ['FREQ=DAILY', undefined, 'Every day'],
    ['FREQ=DAILY;INTERVAL=3', undefined, 'Every 3 days'],
    ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', undefined, 'Every weekday'],
    ['FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR', undefined, 'Every weekday'],
    ['FREQ=DAILY;BYDAY=SA,SU', undefined, 'Every Saturday and Sunday'],
    ['FREQ=DAILY;INTERVAL=2;BYDAY=MO', undefined, 'Every 2 days, on Monday'],
    ['FREQ=WEEKLY;BYDAY=MO', undefined, 'Weekly on Monday'],
    ['FREQ=WEEKLY', '2026-12-09', 'Weekly on Wednesday'],
    ['FREQ=WEEKLY', undefined, 'Weekly'],
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO', undefined, 'Every 2 weeks on Monday'],
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR', undefined, 'Every 2 weeks on Monday, Wednesday and Friday'],
    ['FREQ=MONTHLY;BYDAY=-1FR', undefined, 'Monthly on the last Friday'],
    ['FREQ=MONTHLY;BYDAY=2TU', undefined, 'Monthly on the second Tuesday'],
    ['FREQ=MONTHLY;BYDAY=-2TU', undefined, 'Monthly on the second to last Tuesday'],
    ['FREQ=MONTHLY;BYDAY=MO', undefined, 'Monthly on every Monday'],
    ['FREQ=MONTHLY;BYMONTHDAY=1;COUNT=6', undefined, 'Monthly on day 1, 6 times'],
    ['FREQ=MONTHLY;BYMONTHDAY=1,15', undefined, 'Monthly on days 1 and 15'],
    ['FREQ=MONTHLY;BYMONTHDAY=-1', undefined, 'Monthly on the last day'],
    ['FREQ=MONTHLY', '2026-12-14', 'Monthly on day 14'],
    ['FREQ=MONTHLY;INTERVAL=3', undefined, 'Every 3 months'],
    ['FREQ=MONTHLY;BYMONTHDAY=13;BYDAY=FR', undefined, 'Monthly on day 13 when it is Friday'],
    ['FREQ=MONTHLY;BYMONTHDAY=1;BYMONTH=1,7', undefined, 'Monthly on day 1 in January and July'],
    [
      'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
      undefined,
      'Monthly on every Monday, Tuesday, Wednesday, Thursday and Friday, only the last of those each month',
    ],
    ['FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=14', undefined, 'Yearly on 14 March'],
    ['FREQ=YEARLY', '2027-03-14', 'Yearly on 14 March'],
    ['FREQ=YEARLY', undefined, 'Yearly'],
    ['FREQ=YEARLY;BYMONTH=3', '2027-01-14', 'Yearly on 14 March'],
    ['FREQ=YEARLY;BYMONTH=3', undefined, 'Yearly in March'],
    ['FREQ=YEARLY;BYMONTH=3,9', '2027-01-14', 'Yearly on day 14 of March and September'],
    ['FREQ=YEARLY;BYDAY=-1FR;BYMONTH=3', undefined, 'Yearly on the last Friday of March'],
    ['FREQ=YEARLY;BYDAY=20MO', undefined, 'Yearly on the 20th Monday of the year'],
    ['FREQ=YEARLY;BYDAY=MO;BYMONTH=6', undefined, 'Yearly on every Monday in June'],
    ['FREQ=YEARLY;BYMONTHDAY=1', undefined, 'Yearly on day 1 of every month'],
    ['FREQ=YEARLY;BYMONTHDAY=-1;BYMONTH=2', undefined, 'Yearly on the last day of February'],
    ['FREQ=YEARLY;INTERVAL=2;BYMONTH=3;BYMONTHDAY=14', undefined, 'Every 2 years on 14 March'],
    ['FREQ=DAILY;UNTIL=20270601', undefined, 'Every day, until 1 June 2027'],
    ['FREQ=DAILY;COUNT=1', undefined, 'Every day, once'],
  ]
  for (const [rule, start, text] of cases) {
    it(`describes ${rule}${start ? ` from ${start}` : ''}`, () => assert.equal(describe_(rule, start), text))
  }
})

describe('scheduleSchema recurrence', () => {
  it('stores the canonical rule', () => {
    const schedule = scheduleSchema.parse({
      recurrence: 'rrule:byday=mo;freq=weekly;interval=2',
      times: ['08:00'],
    })
    assert.equal(schedule.recurrence, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO')
  })

  it('rejects an unsupported rule with its message', () => {
    const result = scheduleSchema.safeParse({ recurrence: 'FREQ=HOURLY', times: ['08:00'] })
    assert.ok(!result.success)
    assert.match(result.error.issues[0]!.message, /FREQ=HOURLY is not supported/)
  })

  it('rejects weekdays alongside a rule', () => {
    const result = scheduleSchema.safeParse({ recurrence: 'FREQ=DAILY', times: ['08:00'], weekdays: [1, 2] })
    assert.ok(!result.success)
    assert.match(result.error.issues[0]!.message, /BYDAY/)
    assert.ok(
      scheduleSchema.safeParse({
        recurrence: 'FREQ=DAILY',
        times: ['08:00'],
        weekdays: [1, 2, 3, 4, 5, 6, 7],
      }).success,
    )
  })

  it('keeps a schedule without a rule as it was', () => {
    assert.deepEqual(scheduleSchema.parse({ times: ['08:00'], weekdays: [1, 3] }), {
      day_starts_at: '04:00',
      times: ['08:00'],
      weekdays: [1, 3],
    })
  })
})

describe('describeSchedule', () => {
  it('reads a rule with its times, start and end', () => {
    assert.equal(
      describeSchedule({
        recurrence: 'FREQ=WEEKLY;INTERVAL=2',
        start_date: '2026-12-07',
        times: ['20:00', '08:00'],
      }),
      'Every 2 weeks on Monday at 08:00 and 20:00, from 7 December 2026',
    )
    assert.equal(
      describeSchedule({
        recurrence: 'FREQ=MONTHLY;BYMONTHDAY=1;COUNT=6',
        start_date: '2027-01-01',
        times: ['09:00'],
      }),
      'Monthly on day 1 at 09:00, 6 times, from 1 January 2027',
    )
  })

  it('reads weekdays without a rule', () => {
    assert.equal(
      describeSchedule({ times: ['08:00'], weekdays: [1, 2, 3, 4, 5, 6, 7] }),
      'Every day at 08:00',
    )
    assert.equal(describeSchedule({ times: ['08:00'], weekdays: [5, 1, 2, 3, 4] }), 'Every weekday at 08:00')
    assert.equal(
      describeSchedule({ end_date: '2027-06-01', times: ['08:00'], weekdays: [1, 3] }),
      'Every Monday and Wednesday at 08:00, until 1 June 2027',
    )
  })
})
