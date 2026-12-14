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

const yoga = (iso: string) =>
  insertActivity(getTestUser(), {
    activity_type: 'yoga',
    end_time: new Date(evening(iso).getTime() + 20 * MINUTE_MS),
    source: 'manual',
    start_time: evening(iso),
  })

const run = (excludeFlagged = false) =>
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
    { control: 'same_time', tz: 'UTC' },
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
    for (const iso of yogaDays.keys()) await yoga(iso)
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
})
