import type { ScorecardArea } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  deleteScorecard,
  getScorecard,
  hasDeletedScorecard,
  restoreScorecard,
  saveScorecard,
} from './scorecards.ts'

const CONTAINER_TIMEOUT = 120_000

const areas: ScorecardArea[] = [
  {
    id: 'aerobic',
    name: 'Aerobic capacity',
    rows: [
      {
        better: 'higher',
        id: 'vo2_max',
        name: 'VO2 max',
        reference: { female: 30, male: 50 },
        source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
        window_months: 12,
      },
    ],
  },
]

describe('Scorecards integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('has none until one is saved, then round-trips it', async () => {
    const user = getTestUser()
    expect(await getScorecard(user)).toBeNull()
    const saved = await saveScorecard(user, { areas, name: 'Mine' })
    expect(saved).toMatchObject({ areas, name: 'Mine' })
    expect(saved.created_at).toBeInstanceOf(Date)
    expect(await getScorecard(user)).toEqual(saved)
  })

  test('saving again replaces the live scorecard rather than adding one', async () => {
    const user = getTestUser()
    const first = await saveScorecard(user, { areas, name: 'Mine' })
    const second = await saveScorecard(user, { areas: [], name: 'Renamed' })
    expect(second.id).toBe(first.id)
    expect(second).toMatchObject({ areas: [], name: 'Renamed' })
    expect(await getScorecard(user)).toMatchObject({ id: first.id, name: 'Renamed' })
  })

  test('delete is soft and reports whether there was one', async () => {
    const user = getTestUser()
    expect(await deleteScorecard(user)).toBe(false)
    await saveScorecard(user, { areas, name: 'Mine' })
    expect(await deleteScorecard(user)).toBe(true)
    expect(await getScorecard(user)).toBeNull()
    expect(await deleteScorecard(user)).toBe(false)
  })

  test('hasDeletedScorecard says whether there is a deleted one', async () => {
    const user = getTestUser()
    expect(await hasDeletedScorecard(user)).toBe(false)
    await saveScorecard(user, { areas, name: 'Mine' })
    expect(await hasDeletedScorecard(user)).toBe(false)
    await deleteScorecard(user)
    expect(await hasDeletedScorecard(user)).toBe(true)
    await restoreScorecard(user)
    expect(await hasDeletedScorecard(user)).toBe(false)
  })

  test('saving after a delete creates a new scorecard', async () => {
    const user = getTestUser()
    const first = await saveScorecard(user, { areas, name: 'Old' })
    await deleteScorecard(user)
    const second = await saveScorecard(user, { areas, name: 'New' })
    expect(second.id).not.toBe(first.id)
  })

  test('restore brings back the most recently deleted one, only while none is live', async () => {
    const user = getTestUser()
    expect(await restoreScorecard(user)).toBeNull()
    const first = await saveScorecard(user, { areas, name: 'First' })
    await deleteScorecard(user)
    const second = await saveScorecard(user, { areas, name: 'Second' })
    expect(await restoreScorecard(user)).toBeNull()
    await deleteScorecard(user)
    const restored = await restoreScorecard(user)
    expect(restored?.id).toBe(second.id)
    expect(await getScorecard(user)).toMatchObject({ id: second.id, name: 'Second' })
    await deleteScorecard(user)
    expect((await restoreScorecard(user))?.id).toBe(second.id)
    expect(first.id).not.toBe(second.id)
  })
})
