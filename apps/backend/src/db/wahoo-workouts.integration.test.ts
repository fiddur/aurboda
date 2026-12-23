import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  deleteWahooHistory,
  getWahooHistory,
  getWahooWorkouts,
  setWahooHistory,
  setWahooWorkoutOutcome,
} from './wahoo-workouts.ts'

const CONTAINER_TIMEOUT = 120_000

describe('Wahoo workouts integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('answers no rows for workouts never seen, and for no ids', async () => {
    const user = getTestUser()
    expect((await getWahooWorkouts(user, [1, 2])).size).toBe(0)
    expect((await getWahooWorkouts(user, [])).size).toBe(0)
  })

  test('stores an outcome per workout and answers only the asked ids', async () => {
    const user = getTestUser()
    await setWahooWorkoutOutcome(user, 5_000_000_001, 'imported')
    await setWahooWorkoutOutcome(user, 2, 'no_file')
    await setWahooWorkoutOutcome(user, 3, 'imported')

    const rows = await getWahooWorkouts(user, [5_000_000_001, 2, 4])
    expect([...rows.keys()].sort()).toEqual([2, 5_000_000_001])
    expect(rows.get(5_000_000_001)).toMatchObject({
      attempts: 0,
      outcome: 'imported',
      workout_id: 5_000_000_001,
    })
    expect(rows.get(2)).toMatchObject({ attempts: 0, outcome: 'no_file' })
    expect(rows.get(2)?.updated_at).toBeInstanceOf(Date)
  })

  test('each failure adds an attempt; a later outcome replaces it and keeps the count', async () => {
    const user = getTestUser()
    await setWahooWorkoutOutcome(user, 7, 'failed')
    await setWahooWorkoutOutcome(user, 7, 'failed')
    expect((await getWahooWorkouts(user, [7])).get(7)).toMatchObject({ attempts: 2, outcome: 'failed' })

    await setWahooWorkoutOutcome(user, 7, 'imported')
    expect((await getWahooWorkouts(user, [7])).get(7)).toMatchObject({ attempts: 2, outcome: 'imported' })
  })
  test('a workout still without a file keeps the time it was first found so', async () => {
    const user = getTestUser()
    await setWahooWorkoutOutcome(user, 9, 'no_file')
    const first = (await getWahooWorkouts(user, [9])).get(9)?.updated_at
    await new Promise((resolve) => setTimeout(resolve, 20))
    await setWahooWorkoutOutcome(user, 9, 'no_file')
    expect((await getWahooWorkouts(user, [9])).get(9)?.updated_at).toEqual(first)

    await setWahooWorkoutOutcome(user, 9, 'imported')
    expect((await getWahooWorkouts(user, [9])).get(9)?.updated_at.getTime()).toBeGreaterThan(first!.getTime())
  })

  test('the history starts at page 1, keeps where it got, and is forgotten on delete', async () => {
    const user = getTestUser()
    expect(await getWahooHistory(user)).toEqual({ complete: false, next_page: 1 })

    await setWahooHistory(user, { complete: false, next_page: 7 })
    expect(await getWahooHistory(user)).toEqual({ complete: false, next_page: 7 })
    await setWahooHistory(user, { complete: true, next_page: 12 })
    expect(await getWahooHistory(user)).toEqual({ complete: true, next_page: 12 })

    await deleteWahooHistory(user)
    expect(await getWahooHistory(user)).toEqual({ complete: false, next_page: 1 })
  })
})
