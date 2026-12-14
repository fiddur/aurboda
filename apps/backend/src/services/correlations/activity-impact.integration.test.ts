import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import type { TimeSeriesPoint } from '../../db/types.ts'

import { query } from '../../db/connection.ts'
import { insertActivity, insertActivityTypeDefinition, insertTimeSeries } from '../../db/index.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { getActivityImpact } from './activity-impact.ts'

const CONTAINER_TIMEOUT = 120_000
const MINUTE_MS = 60_000
const DAY_MS = 86_400_000

const since = new Date('2026-05-01T00:00:00Z')
const until = new Date('2026-05-31T00:00:00Z')
const evening = (iso: string) => new Date(`${iso}T18:00:00Z`)

/** Yoga days in the period, with how far each strays from a 4-point extra drop. */
const yogaDays = new Map([
  ['2026-05-04', 0.5],
  ['2026-05-14', -0.5],
  ['2026-05-17', 1],
  ['2026-05-24', -1],
])

const sessionNames = new Map([
  ['2026-05-04', 'Morning flow'],
  ['2026-05-14', 'Evening Flów'],
  ['2026-05-17', 'Slow flow'],
  ['2026-05-24', 'Yin'],
])

/** Stress of 50 until 18:00 every evening and 40 after, or 36 give or take on a yoga day. */
const stress = (): TimeSeriesPoint[] => {
  const points: TimeSeriesPoint[] = []
  for (
    let day = Date.parse('2026-04-15T00:00:00Z');
    day < Date.parse('2026-06-10T00:00:00Z');
    day += DAY_MS
  ) {
    const iso = new Date(day).toISOString().slice(0, 10)
    const noise = yogaDays.get(iso)
    for (let m = -60; m < 90; m += 5) {
      const value = m < 0 ? 50 : noise === undefined ? 40 : 36 + noise
      points.push({
        metric: 'stress_level',
        source: 'garmin',
        time: new Date(evening(iso).getTime() + m * MINUTE_MS),
        value,
      })
    }
  }
  return points
}

const yoga = (iso: string, data?: Record<string, unknown>) =>
  insertActivity(getTestUser(), {
    activity_type: 'yoga',
    ...(data ? { data } : {}),
    end_time: new Date(evening(iso).getTime() + 20 * MINUTE_MS),
    source: 'manual',
    start_time: evening(iso),
  })

const run = (excludeFlagged = false, slicing: { breakdown?: string; fieldGroups?: string[] } = {}) =>
  getActivityImpact(
    getTestUser(),
    'yoga',
    'activity_type',
    30,
    30,
    undefined,
    until,
    since,
    'exact',
    [],
    { control: 'same_time', tz: 'UTC', ...slicing },
    { excludeFlagged },
  )

describe('activity impact against the same hours on days without it', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
    const user = getTestUser()
    await query(user, `DELETE FROM activity_type_definitions WHERE is_builtin = false`)
    for (const iso of yogaDays.keys()) await yoga(iso, { session_name: sessionNames.get(iso) })
    await insertTimeSeries(user, stress())
  }, CONTAINER_TIMEOUT)

  test('the difference is the extra drop, beyond the evening one every day has', async () => {
    const result = await run()

    expect(result.occurrences).toBe(4)
    expect(result.stress_effect.change).toBe(-14)
    expect(result.control?.stress_effect.change).toBe(-10)
    expect(result.control?.stress_difference).toMatchObject({
      control_change: -10,
      difference: -4,
      paired_occurrences: 4,
      session_change: -14,
    })
    expect(result.control?.stress_difference.p_value).not.toBeNull()
    expect(result.control?.stress_difference.p_value_adjusted).not.toBeNull()
    // 14 days each, less the yoga days among them: May 14 has May 17, May 17 has May 14 and 24, May 24 has May 17.
    expect(result.control?.days).toBe(14 + 13 + 12 + 13)
    expect(result.control?.occurrences).toBe(4)
  })

  test('a session before the period blocks its day too', async () => {
    await yoga('2026-04-28')

    const result = await run()

    expect(result.total_occurrences).toBe(4)
    expect(result.control?.days).toBe(13 + 13 + 12 + 13)
  })

  test("a flagged window over a control day leaves that day's data out", async () => {
    const user = getTestUser()
    await insertActivityTypeDefinition(user, {
      display_category: 'other',
      display_name: 'Gathering',
      name: 'gathering',
    })
    await insertActivity(user, {
      activity_type: 'gathering',
      data: { exclude_from_baseline: true },
      end_time: new Date('2026-05-07T20:00:00Z'),
      source: 'manual',
      start_time: new Date('2026-05-07T16:00:00Z'),
    })

    const kept = await run(false)
    const excluded = await run(true)

    expect(kept.control?.days).toBe(52)
    // May 7 was a control day of May 4 and of May 14.
    expect(excluded.control?.days).toBe(50)
    expect(excluded.control?.stress_difference.difference).toBe(-4)
  })

  test('word groups of a data field get their own control, their differences in the family', async () => {
    const result = await run(false, { breakdown: 'field:session_name', fieldGroups: ['flow'] })

    const groups = result.breakdown!.groups
    expect(groups.map((g) => [g.key, g.occurrences])).toEqual([
      ['flow', 3],
      ['(other)', 1],
    ])
    expect(groups.every((g) => g.control !== undefined)).toBe(true)
    const flow = groups[0].control!.stress_difference
    // The three flow days stray from the 4-point drop by 0.5, -0.5 and 1.
    expect(flow.difference).toBe(-3.7)
    expect(flow.p_value).not.toBeNull()
    expect(flow.p_value_adjusted).not.toBeNull()
    const tested = [
      result.stress_effect,
      result.control!.stress_difference,
      ...groups.flatMap((g) => [g.stress_effect, g.control!.stress_difference]),
    ].filter((t) => t.p_value !== null)
    expect(tested.length).toBeGreaterThanOrEqual(4)
    expect(result.comparisons).toBe(tested.length)
  })

  test('values with fewer than 3 sessions fold into (other)', async () => {
    const result = await run(false, { breakdown: 'field:session_name' })

    expect(result.breakdown?.groups.map((g) => [g.key, g.occurrences])).toEqual([['(other)', 4]])
    expect(result.breakdown?.omitted_groups).toBe(0)
    expect(result.breakdown?.groups[0].control?.stress_difference.difference).toBe(-4)
  })
})
