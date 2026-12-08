import { describe, expect, test } from 'vitest'

import { applyVeryFitSleepNotes, parseVeryFitSleepNotes } from './veryfit-sleep-notes.ts'

const ISSUE_EXAMPLE =
  'totalSeconds=27060;fallAsleep=2026-12-05 02:06:00;wakeUp=2026-12-05 09:37:00;deep=6600;light=16800;awake=300;rem=3360;breathQuality=70;avgRespirRate=14;score=77;nap=0;'

describe('parseVeryFitSleepNotes', () => {
  test('parses the VeryFit sleep result from the issue', () => {
    expect(parseVeryFitSleepNotes(ISSUE_EXAMPLE)).toEqual({
      data: {
        avg_respiration_rate: 14,
        awake_seconds: 300,
        deep_sleep_seconds: 6600,
        light_sleep_seconds: 16800,
        rem_sleep_seconds: 3360,
        sleep_score: 77,
        veryfit: {
          breath_quality: 70,
          fall_asleep: '2026-12-05 02:06:00',
          nap: 0,
          total_seconds: 27060,
          wake_up: '2026-12-05 09:37:00',
        },
      },
      leftover: undefined,
      score: 77,
    })
  })

  test('skips blank segments and a trailing separator', () => {
    expect(parseVeryFitSleepNotes(';;deep=10;; ;score=50;;')).toEqual({
      data: { deep_sleep_seconds: 10, sleep_score: 50 },
      leftover: undefined,
      score: 50,
    })
  })

  test('accepts spaces around = and ;', () => {
    expect(parseVeryFitSleepNotes('  deep = 10 ;  score =  60  ; ')).toEqual({
      data: { deep_sleep_seconds: 10, sleep_score: 60 },
      leftover: undefined,
      score: 60,
    })
  })

  test('accepts newline separators', () => {
    expect(parseVeryFitSleepNotes('deep=10\nrem=20\r\nscore=70')).toEqual({
      data: { deep_sleep_seconds: 10, rem_sleep_seconds: 20, sleep_score: 70 },
      leftover: undefined,
      score: 70,
    })
  })

  test('keeps free text mixed in as leftover', () => {
    expect(parseVeryFitSleepNotes('Slept well;deep=10;score=70;woke up once')).toEqual({
      data: { deep_sleep_seconds: 10, sleep_score: 70 },
      leftover: 'Slept well; woke up once',
      score: 70,
    })
  })

  test('puts an unknown key under veryfit in snake_case', () => {
    expect(parseVeryFitSleepNotes('score=70;sleepEfficiency=93;HRVAvg=41')?.data).toEqual({
      sleep_score: 70,
      veryfit: { hrv_avg: 41, sleep_efficiency: 93 },
    })
  })

  test('matches mapped keys case-insensitively', () => {
    expect(parseVeryFitSleepNotes('Score=80;DEEP=10;AvgRespirRate=13')?.data).toEqual({
      avg_respiration_rate: 13,
      deep_sleep_seconds: 10,
      sleep_score: 80,
    })
  })

  test('a mapped key with a non-numeric value is kept like an unmapped one', () => {
    expect(parseVeryFitSleepNotes('score=70;deep=n/a')?.data).toEqual({
      sleep_score: 70,
      veryfit: { deep: 'n/a' },
    })
  })

  test('is undefined without a score', () => {
    expect(parseVeryFitSleepNotes('deep=10;light=20')).toBeUndefined()
  })

  test.each(['101', '-1', 'good', ''])('is undefined for score=%s', (score) => {
    expect(parseVeryFitSleepNotes(`deep=10;score=${score}`)).toBeUndefined()
  })

  test('is undefined for plain free text', () => {
    expect(parseVeryFitSleepNotes('Slept well')).toBeUndefined()
  })

  test('needs at least two key=value segments', () => {
    expect(parseVeryFitSleepNotes('score=77')).toBeUndefined()
    expect(parseVeryFitSleepNotes('score=77; slept well')).toBeUndefined()
  })

  test.each(['null', '', '   '])('is undefined for %j', (notes) => {
    expect(parseVeryFitSleepNotes(notes)).toBeUndefined()
  })

  test('splits a segment at its first =', () => {
    expect(parseVeryFitSleepNotes('score=70;formula=a=b')?.data).toEqual({
      sleep_score: 70,
      veryfit: { formula: 'a=b' },
    })
  })

  test('keeps date values with spaces and colons as strings', () => {
    expect(parseVeryFitSleepNotes('score=70;fallAsleep=2026-12-05 02:06:00')?.data).toEqual({
      sleep_score: 70,
      veryfit: { fall_asleep: '2026-12-05 02:06:00' },
    })
  })
})

describe('applyVeryFitSleepNotes', () => {
  const record = { endTime: '2026-12-05T08:37:00Z', notes: ISSUE_EXAMPLE, startTime: '2026-12-05T01:06:00Z' }

  test('drops the notes from the data when everything parsed', () => {
    const result = applyVeryFitSleepNotes(record, record.notes)
    expect(result?.notes).toBeUndefined()
    expect(result?.score).toBe(77)
    expect(result?.data).not.toHaveProperty('notes')
    expect(result?.data).toMatchObject({
      deep_sleep_seconds: 6600,
      endTime: '2026-12-05T08:37:00Z',
      sleep_score: 77,
      startTime: '2026-12-05T01:06:00Z',
      veryfit: { breath_quality: 70 },
    })
  })

  test('keeps the leftover text as the notes', () => {
    const notes = 'deep=10;score=70;Felt rested'
    expect(applyVeryFitSleepNotes({ notes, startTime: 'x' }, notes)).toEqual({
      data: { deep_sleep_seconds: 10, notes: 'Felt rested', sleep_score: 70, startTime: 'x' },
      notes: 'Felt rested',
      score: 70,
    })
  })

  test('is undefined for notes that are not VeryFit', () => {
    expect(applyVeryFitSleepNotes({ notes: 'Slept well' }, 'Slept well')).toBeUndefined()
    expect(applyVeryFitSleepNotes({}, undefined)).toBeUndefined()
  })
})
