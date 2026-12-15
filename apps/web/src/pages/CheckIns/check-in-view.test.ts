import type { CheckIn, CheckInForm, CheckInQuestion, DueSlot } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  answeredLine,
  checkInScheduleLine,
  nextDatesLine,
  checkInSeries,
  fillHref,
  formatAnswer,
  latestByForm,
  dueCardActions,
  openSlots,
  showsDueCard,
  slotActions,
  slotLabel,
  whenLine,
} from './check-in-view'

const rested: CheckInQuestion = {
  key: 'rested',
  logs_to: { metric: 'rested' },
  max: 5,
  min: 1,
  prompt: 'How rested?',
  required: true,
  type: 'scale',
}

const form: CheckInForm = {
  archived: false,
  created_at: '2026-11-01T08:00:00.000Z',
  deleted_at: null,
  description: null,
  id: '00000000-0000-4000-8000-000000000001',
  is_routine: false,
  name: 'Morning',
  notify: true,
  questions: [{ key: 'note', prompt: 'Note', required: false, type: 'text' }, rested],
  schedule: null,
  score: null,
  updated_at: '2026-11-01T08:00:00.000Z',
  version: 2,
}

const checkIn = (patch: Partial<CheckIn>): CheckIn => ({
  activities: {},
  answered_at: '2026-11-20T07:12:00.000Z',
  answers: {},
  created_at: '2026-11-20T07:12:00.000Z',
  deleted_at: null,
  entity_id: null,
  entity_type: null,
  form_id: form.id,
  form_name: form.name,
  form_version: 1,
  id: '00000000-0000-4000-8000-000000000010',
  logged: {},
  note: null,
  questions: [rested],
  scheduled_for: null,
  score: null,
  status: 'answered',
  updated_at: '2026-11-20T07:12:00.000Z',
  ...patch,
})

describe('checkInScheduleLine', () => {
  test('says the days, the times and the dates', () => {
    expect(
      checkInScheduleLine({
        day_starts_at: '04:00',
        times: ['21:00', '08:00'],
        weekdays: [1, 2, 3, 4, 5, 6, 7],
      }),
    ).toBe('Every day at 08:00 and 21:00')
    expect(
      checkInScheduleLine({
        day_starts_at: '04:00',
        start_date: '2026-12-01',
        times: ['07:30'],
        weekdays: [1, 2, 3, 4, 5],
      }),
    ).toBe('Weekdays at 07:30, from 1 December 2026')
    expect(
      checkInScheduleLine({
        day_starts_at: '04:00',
        end_date: '2027-01-31',
        times: ['07:30'],
        weekdays: [6, 7],
      }),
    ).toBe('Weekends at 07:30, until 31 January 2027')
  })

  test('writes the dates the same way whatever the locale, as the calendar dates they are', () => {
    const schedule = {
      day_starts_at: '04:00',
      end_date: '2027-01-31',
      start_date: '2027-01-01',
      times: ['07:30'],
      weekdays: [1, 2, 3, 4, 5, 6, 7],
    }
    const expected = 'Every day at 07:30, from 1 January 2027 to 31 January 2027'
    const DateTimeFormat = Intl.DateTimeFormat
    try {
      for (const locale of ['en-US', 'de-DE', 'sv-SE']) {
        Intl.DateTimeFormat = ((requested?: string | string[], options?: Intl.DateTimeFormatOptions) =>
          new DateTimeFormat(requested ?? locale, options)) as typeof Intl.DateTimeFormat
        expect(checkInScheduleLine(schedule)).toBe(expected)
      }
    } finally {
      Intl.DateTimeFormat = DateTimeFormat
    }
  })

  test('says a recurrence in words, with its times before its end, in the format of its until', () => {
    const repeat = { day_starts_at: '04:00', times: ['20:00', '08:00'], weekdays: [1, 2, 3, 4, 5, 6, 7] }
    expect(
      checkInScheduleLine({
        ...repeat,
        recurrence: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO',
        start_date: '2026-12-07',
      }),
    ).toBe('Every 2 weeks on Monday at 08:00 and 20:00, from 7 December 2026')
    expect(
      checkInScheduleLine({
        ...repeat,
        recurrence: 'FREQ=MONTHLY;BYDAY=-1FR;COUNT=6',
        start_date: '2026-12-01',
      }),
    ).toBe('Monthly on the last Friday at 08:00 and 20:00, 6 times, from 1 December 2026')
    expect(
      checkInScheduleLine({ ...repeat, recurrence: 'FREQ=DAILY;UNTIL=20270601', start_date: '2026-12-01' }),
    ).toBe('Every day at 08:00 and 20:00, until 1 June 2027, from 1 December 2026')
  })
})

describe('nextDatesLine', () => {
  test('lists the next dates in the long date format', () => {
    expect(nextDatesLine(['2026-12-07', '2026-12-21'])).toBe('Next: 7 December 2026, 21 December 2026')
  })
})

describe('slotLabel', () => {
  test('one line per state', () => {
    expect(slotLabel({ state: 'due', time: '08:00' })).toBe('Due now')
    expect(slotLabel({ state: 'upcoming', time: '21:00' })).toBe('Later today at 21:00')
    expect(slotLabel({ state: 'done', time: '08:00' })).toBe('Done')
    expect(slotLabel({ state: 'missed', time: '08:00' })).toBe('Missed')
  })

  test('a slot still due from an earlier day says since when', () => {
    expect(slotLabel({ date: '2026-12-03', state: 'due', time: '08:00' }, '2026-12-09')).toBe(
      'Due since 3 Dec',
    )
    expect(slotLabel({ date: '2026-12-09', state: 'due', time: '08:00' }, '2026-12-09')).toBe('Due now')
  })
})

describe('fillHref', () => {
  test('carries the slot when there is one', () => {
    expect(fillHref('f1')).toBe('/check-ins/f1')
    expect(fillHref('f1', '2026-11-20T07:00:00.000Z')).toBe('/check-ins/f1?slot=2026-11-20T07%3A00%3A00.000Z')
  })
})

describe('whenLine and answeredLine', () => {
  const now = new Date(2026, 10, 20, 12, 0)
  test('today, yesterday, this year and before', () => {
    expect(whenLine(new Date(2026, 10, 20, 8, 12), now)).toBe('today 08:12')
    expect(whenLine(new Date(2026, 10, 19, 21, 3), now)).toBe('yesterday 21:03')
    expect(whenLine(new Date(2026, 10, 3, 8, 12), now)).toBe('3 Nov 08:12')
    expect(whenLine(new Date(2025, 10, 3, 8, 12), now)).toBe('3 Nov 2025 08:12')
  })

  test('adds the score when there is one', () => {
    const at = new Date(2026, 10, 20, 8, 12).toISOString()
    expect(answeredLine({ answered_at: at, score: null }, now)).toBe('Answered today 08:12')
    expect(answeredLine({ answered_at: at, score: 14 }, now)).toBe('Answered today 08:12, score 14')
  })
})

describe('latestByForm', () => {
  test('keeps the first, newest, of each form', () => {
    const newest = checkIn({ id: '00000000-0000-4000-8000-000000000011' })
    const older = checkIn({ answered_at: '2026-11-19T07:00:00.000Z' })
    expect(latestByForm([newest, older]).get(form.id)?.id).toBe(newest.id)
  })
})

describe('formatAnswer', () => {
  test('reads each type in words', () => {
    expect(formatAnswer(rested, 4)).toBe('4 of 1–5')
    expect(formatAnswer({ key: 'c', prompt: 'c', required: false, type: 'number', unit: 'mg' }, 2.5)).toBe(
      '2.5 mg',
    )
    expect(formatAnswer({ key: 'p', prompt: 'p', required: false, type: 'yes_no' }, false)).toBe('No')
    const options = [
      { key: 'a', label: 'Alpha' },
      { key: 'b', label: 'Beta' },
    ]
    expect(
      formatAnswer({ key: 'm', options, prompt: 'm', required: false, type: 'multi_choice' }, ['a', 'b']),
    ).toBe('Alpha, Beta')
    expect(formatAnswer(rested, undefined)).toBe('—')
  })
})

describe('checkInSeries', () => {
  test('charts the first logged question, oldest first, read against the version answered', () => {
    const series = checkInSeries(form, [
      checkIn({ answered_at: '2026-11-20T07:00:00.000Z', answers: { rested: 4 } }),
      checkIn({ answered_at: '2026-11-19T07:00:00.000Z', answers: { rested: 2 } }),
      checkIn({ answered_at: '2026-11-18T07:00:00.000Z', answers: {} }),
    ])
    expect(series).toEqual({
      label: 'How rested?',
      metric: 'rested',
      points: [
        { date: '2026-11-19T07:00:00.000Z', value: 2 },
        { date: '2026-11-20T07:00:00.000Z', value: 4 },
      ],
    })
  })

  test('charts the score when the form has one, and nothing without either', () => {
    const scored = { ...form, score: { metric: 'wellbeing', questions: ['rested'] } }
    expect(checkInSeries(scored, [checkIn({ score: 12 })])?.points).toEqual([
      { date: '2026-11-20T07:12:00.000Z', value: 12 },
    ])
    expect(checkInSeries({ ...form, questions: [form.questions[0]] }, [])).toBeNull()
  })
})

describe('showsDueCard and openSlots', () => {
  const schedule = { day_starts_at: '04:00', times: ['08:00'], weekdays: [1, 2, 3, 4, 5, 6, 7] }

  test('needs a live scheduled form and the page in the menu', () => {
    expect(showsDueCard([{ ...form, schedule }], false)).toBe(true)
    expect(showsDueCard([{ ...form, schedule }], true)).toBe(false)
    expect(showsDueCard([form], false)).toBe(false)
    expect(showsDueCard([{ ...form, archived: true, schedule }], false)).toBe(false)
  })

  test('lists due slots before upcoming ones and leaves out the rest', () => {
    const slot = (state: DueSlot['state'], time: string): DueSlot => ({
      check_in_id: null,
      date: '2026-11-20',
      form_id: form.id,
      form_name: form.name,
      scheduled_for: `2026-11-20T${time}:00.000Z`,
      state,
      time,
    })
    expect(
      openSlots([
        slot('done', '07:00'),
        slot('upcoming', '21:00'),
        slot('due', '12:00'),
        slot('missed', '06:00'),
      ]).map((s) => s.time),
    ).toEqual(['12:00', '21:00'])
  })
})

describe('slotActions and dueCardActions', () => {
  test('a due slot is confirmed (a routine), filled in or skipped; an upcoming one filled in early', () => {
    expect(slotActions({ state: 'due' }, true)).toEqual({ confirm: true, fill: true, skip: true })
    expect(slotActions({ state: 'due' }, false)).toEqual({ confirm: false, fill: true, skip: true })
    expect(slotActions({ state: 'upcoming' }, true)).toEqual({ confirm: false, fill: true, skip: false })
    for (const state of ['done', 'skipped', 'missed'] as const) {
      expect(slotActions({ state }, true)).toEqual({ confirm: false, fill: false, skip: false })
    }
  })

  test("Home's card offers Done and Skip for a routine's due slot, else the link", () => {
    expect(dueCardActions({ state: 'due' }, true)).toEqual({ confirm: true, fill: false, skip: true })
    expect(dueCardActions({ state: 'due' }, false)).toEqual({ confirm: false, fill: true, skip: false })
    expect(dueCardActions({ state: 'upcoming' }, true)).toEqual({ confirm: false, fill: true, skip: false })
  })
})
