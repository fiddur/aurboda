import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  getDerivedMetricStamp,
  mutateDerivedMetricStamp,
  setDerivedMetricStamp,
} from './derived-metric-state.ts'

const CONTAINER_TIMEOUT = 120_000

describe('derived metric state integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('has no stamp until one is set, then gives the latest', async () => {
    const user = getTestUser()
    expect(await getDerivedMetricStamp(user, 'strength_score')).toBeNull()

    await setDerivedMetricStamp(user, 'strength_score', 'a')
    await setDerivedMetricStamp(user, 'strength_score', 'b')
    await setDerivedMetricStamp(user, 'other', 'c')

    expect(await getDerivedMetricStamp(user, 'strength_score')).toBe('b')
    expect(await getDerivedMetricStamp(user, 'other')).toBe('c')
  })

  test('a mutation creates the stamp, then changes it', async () => {
    const user = getTestUser()
    const seen: (string | null)[] = []

    expect(
      await mutateDerivedMetricStamp(user, 'workout_efforts', (current) => {
        seen.push(current)
        return 'a'
      }),
    ).toBe('a')
    expect(
      await mutateDerivedMetricStamp(user, 'workout_efforts', (current) => {
        seen.push(current)
        return `${current}b`
      }),
    ).toBe('ab')

    expect(seen).toEqual([null, 'a'])
    expect(await getDerivedMetricStamp(user, 'workout_efforts')).toBe('ab')
  })

  test('concurrent mutations of a missing stamp all land', async () => {
    const user = getTestUser()
    const count = (current: string | null) => String(Number(current ?? '0') + 1)

    await Promise.all(
      Array.from({ length: 8 }, () => mutateDerivedMetricStamp(user, 'workout_efforts', count)),
    )

    expect(await getDerivedMetricStamp(user, 'workout_efforts')).toBe('8')
  })
})
