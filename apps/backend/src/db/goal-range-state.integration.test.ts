import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { listGoalRangeStates, saveGoalRangeStates } from './goal-range-state.ts'

const CONTAINER_TIMEOUT = 120_000

const A = 'a0000002-0000-4000-8000-000000000002'
const B = 'b0000001-0000-4000-8000-000000000001'

describe('goal range state', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('is empty at first', async () => {
    expect(await listGoalRangeStates(getTestUser())).toEqual([])
  })

  test('saves rows and lists them', async () => {
    const user = getTestUser()
    await saveGoalRangeStates(
      user,
      [
        { goal_id: A, max: 600, over: true },
        { goal_id: B, max: 100.5, over: false },
      ],
      [],
    )
    expect(await listGoalRangeStates(user)).toEqual([
      { goal_id: A, max: 600, over: true },
      { goal_id: B, max: 100.5, over: false },
    ])
  })

  test('upserts a changed row and drops another in one call', async () => {
    const user = getTestUser()
    await saveGoalRangeStates(
      user,
      [
        { goal_id: A, max: 600, over: true },
        { goal_id: B, max: 100, over: false },
      ],
      [],
    )
    await saveGoalRangeStates(user, [{ goal_id: A, max: 900, over: false }], [B])
    expect(await listGoalRangeStates(user)).toEqual([{ goal_id: A, max: 900, over: false }])
  })

  test('empty lists change nothing', async () => {
    const user = getTestUser()
    await saveGoalRangeStates(user, [{ goal_id: A, max: 600, over: true }], [])
    await saveGoalRangeStates(user, [], [])
    expect(await listGoalRangeStates(user)).toEqual([{ goal_id: A, max: 600, over: true }])
  })
})
