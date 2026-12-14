import { describe, expect, test } from 'vitest'

import { controlDays, localDayShift, sameTimeControl, sleepMatchedDays } from './impact-control.ts'
import { type BinnedSeries, type Interval, mergeIntoSessions, timelineBuckets } from './impact.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const T0 = Date.parse('2026-01-01T00:00:00Z')
const noon = (day: number) => T0 + day * DAY + 12 * HOUR
const session = (day: number, minutes = 20): Interval => ({
  end: noon(day) + minutes * MINUTE,
  start: noon(day),
})
const empty: BinnedSeries = { times: [], values: [] }

describe('localDayShift', () => {
  test('keeps the local clock time across the spring-forward change', () => {
    const tz = 'Europe/Stockholm'
    const evening = Date.parse('2026-03-28T18:00:00+01:00')
    expect(localDayShift(evening, 1, tz)).toBe(23 * HOUR)
    expect(localDayShift(evening, -1, tz)).toBe(-24 * HOUR)
    expect(localDayShift(evening + 23 * HOUR, 1, tz)).toBe(24 * HOUR)
    expect(new Date(evening + localDayShift(evening, 1, tz)).toISOString()).toBe('2026-03-29T16:00:00.000Z')
  })
})

describe('controlDays', () => {
  const offsets = (days: { shiftMs: number }[]) => days.map((d) => d.shiftMs / DAY)

  test('every day within a week either way when nothing blocks', () => {
    const s = session(20)
    const [days] = controlDays([s], 30, mergeIntoSessions([s]), 'UTC')
    expect(offsets(days)).toEqual([-7, -6, -5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6, 7])
  })

  test('a session of the activity in the shifted after window removes that day', () => {
    const s = session(20)
    const blocker = { end: noon(23) + 35 * MINUTE, start: noon(23) + 30 * MINUTE }
    const [days] = controlDays([s], 30, mergeIntoSessions([s, blocker]), 'UTC')
    expect(offsets(days)).not.toContain(3)
    expect(days).toHaveLength(13)
  })

  test('with a day-long window the session itself removes the days next to it', () => {
    const s = session(20)
    const [days] = controlDays([s], 1440, mergeIntoSessions([s]), 'UTC')
    expect(offsets(days)).toEqual([-7, -6, -5, -4, -3, -2, 2, 3, 4, 5, 6, 7])
  })

  test('sleep keys only when sleeps are given', () => {
    const s = session(20)
    const nap = { end: noon(22) + 60 * MINUTE, start: noon(22) + 25 * MINUTE }
    const [plain] = controlDays([s], 30, [s], 'UTC')
    expect(plain.every((d) => !('sleep' in d))).toBe(true)
    const [withSleep] = controlDays([s], 30, [s], 'UTC', [nap])
    expect(withSleep.find((d) => d.shiftMs === 2 * DAY)?.sleep).toBe('after')
    expect(withSleep.filter((d) => d.sleep === 'none')).toHaveLength(13)
  })
})

describe('sleepMatchedDays', () => {
  test('keeps every day without a sleep filter or group', () => {
    expect(sleepMatchedDays([])).toBeUndefined()
    expect(sleepMatchedDays([{ dimension: 'duration', keys: ['0-15'] }])).toBeUndefined()
  })

  test('a sleep filter keeps the days whose own sleep passes it', () => {
    const keep = sleepMatchedDays([{ dimension: 'sleep', keys: ['none'] }])!
    expect(keep({ shiftMs: DAY, sleep: 'none' })).toBe(true)
    expect(keep({ shiftMs: DAY, sleep: 'after' })).toBe(false)
    expect(keep({ shiftMs: DAY })).toBe(false)
  })

  test('a sleep group narrows to its key', () => {
    const keep = sleepMatchedDays([{ dimension: 'sleep', keys: ['none', 'after'] }], 'after')!
    expect(keep({ shiftMs: DAY, sleep: 'after' })).toBe(true)
    expect(keep({ shiftMs: DAY, sleep: 'none' })).toBe(false)
    expect(sleepMatchedDays([], 'both')!({ shiftMs: DAY, sleep: 'both' })).toBe(true)
  })

  test('every sleep filter must pass', () => {
    const keep = sleepMatchedDays([
      { dimension: 'sleep', keys: ['none', 'before'] },
      { dimension: 'sleep', keys: ['before', 'both'] },
    ])!
    expect(keep({ shiftMs: DAY, sleep: 'before' })).toBe(true)
    expect(keep({ shiftMs: DAY, sleep: 'none' })).toBe(false)
  })
})

describe('sameTimeControl', () => {
  // Stress drops by 10 at noon every day; on a yoga day it drops by 4 more, give or take a little.
  const sessionDays = [10, 20, 30, 40, 50]
  const noise = [0.5, -0.5, 1, -1, 0]
  const sessions = sessionDays.map((d) => session(d))
  const stressAt = (t: number): number => {
    const day = Math.floor((t - T0) / DAY)
    const afterNoon = (t - T0) % DAY >= 12 * HOUR
    const i = sessionDays.indexOf(day)
    if (!afterNoon) return 50
    return i === -1 ? 40 : 36 + noise[i]
  }
  const series = (keep: (t: number) => boolean = () => true): BinnedSeries => {
    const times: number[] = []
    for (let t = T0; t < T0 + 61 * DAY; t += 5 * MINUTE) if (keep(t)) times.push(t)
    return { times, values: times.map(stressAt) }
  }
  const control = (stress: BinnedSeries = series()) =>
    sameTimeControl({
      blockers: mergeIntoSessions(sessions),
      extraKeys: [],
      series: { hr: empty, hrv: empty, stress },
      sessions,
      tz: 'UTC',
      windowMinutes: 30,
    })
  const all = sessions.map((_, i) => i)

  test('the control change is the daily rhythm and the difference what the sessions add', () => {
    const result = control()(all)
    expect(result.stress_effect.change).toBeCloseTo(-10, 5)
    expect(result.stress_difference).toMatchObject({
      control_change: -10,
      difference: -4,
      paired_occurrences: 5,
      session_change: -14,
    })
    expect(result.stress_difference.p_value).not.toBeNull()
    expect(result.hrv_difference.paired_occurrences).toBe(0)
    expect(result.hrv_difference.difference).toBeNull()
    expect(result.days).toBe(70)
    expect(result.occurrences).toBe(5)
  })

  test('no p-value below three paired sessions', () => {
    const result = control()([0, 1])
    expect(result.stress_difference.paired_occurrences).toBe(2)
    expect(result.stress_difference.p_value).toBeNull()
  })

  test('a session without data before it drops out of the difference, its control days still count', () => {
    const s = sessions[2]
    const result = control(series((t) => t < s.start - 30 * MINUTE || t >= s.start))(all)
    expect(result.stress_difference.paired_occurrences).toBe(4)
    expect(result.stress_effect.paired_occurrences).toBe(5)
    expect(result.days).toBe(70)
  })

  test('the control line has the timeline buckets and pools the bins of every day', () => {
    const result = control()(all)
    expect(
      result.timeline.map(({ end_offset_minutes, phase, start_offset_minutes }) => ({
        end_offset_minutes,
        phase,
        start_offset_minutes,
      })),
    ).toEqual(timelineBuckets(30))
    const [first, , during] = result.timeline
    expect(first.stress).toEqual({ mean: 50, occurrences: 5, sample_count: 3 * 14 * 5, stddev: 0 })
    expect(during.stress).toMatchObject({ mean: 40, sample_count: 4 * 14 * 5 })
    expect(first.hr.sample_count).toBe(0)
    expect(first).not.toHaveProperty('metrics')
  })

  test('keepDay restricts the days used', () => {
    const result = control()(all, (day) => day.shiftMs > 0)
    expect(result.days).toBe(35)
    expect(result.timeline[0].stress.sample_count).toBe(3 * 7 * 5)
    expect(control()(all, () => false)).toMatchObject({ days: 0, occurrences: 0 })
  })

  test('extras get an effect, a difference and bucket stats', () => {
    const result = sameTimeControl({
      blockers: sessions,
      extraKeys: ['body_battery'],
      series: { body_battery: series(), hr: empty, hrv: empty, stress: empty },
      sessions,
      tz: 'UTC',
      windowMinutes: 30,
    })(all)
    expect(result.metric_differences?.body_battery.difference).toBe(-4)
    expect(result.metric_effects?.body_battery.change).toBe(-10)
    expect(result.timeline[0].metrics?.body_battery.sample_count).toBe(210)
  })
})
