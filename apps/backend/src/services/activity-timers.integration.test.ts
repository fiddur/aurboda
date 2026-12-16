import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { query } from '../db/connection.ts'
import { getActivityById, insertActivityTypeDefinition, updateActivityTypeDefinition } from '../db/index.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { listRunningActivities, startActivity, stopActivity, stopOverdueTimers } from './activity-timers.ts'
import { addActivity, deleteActivity } from './mutations.ts'

const CONTAINER_TIMEOUT = 120_000

describe('activity timers (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  const rowCount = async (user: string, id: string): Promise<number> =>
    (await query(user, 'SELECT id FROM activities WHERE id = $1', [id])).rows.length

  test('a started activity is listed as running until it is stopped', async () => {
    const user = getTestUser()
    const start = new Date('2026-12-06T09:00:00Z')
    const started = await startActivity(user, { activity_type: 'meditation', start_time: start })
    expect(started.success).toBe(true)

    expect((await listRunningActivities(user)).map((a) => a.id)).toEqual([started.id])

    const end = new Date('2026-12-06T09:20:00Z')
    const stopped = await stopActivity(user, started.id!, {}, undefined, end)
    expect(stopped).toMatchObject({ activity: { end_time: end.toISOString() }, success: true })

    expect(await listRunningActivities(user)).toEqual([])
    const stored = await getActivityById(user, started.id!)
    expect(stored?.end_time).toEqual(end)
    expect(stored?.data).toMatchObject({ in_progress: false })
  })

  test('starting twice with the same id stores one activity', async () => {
    const user = getTestUser()
    const id = randomUUID()
    const first = await startActivity(user, { activity_type: 'meditation', id }, undefined, new Date())
    const again = await startActivity(
      user,
      { activity_type: 'meditation', id },
      undefined,
      new Date(Date.now() + 5000),
    )

    expect(first).toMatchObject({ id, success: true })
    expect(again).toEqual(first)
    expect(await rowCount(user, id)).toBe(1)
    expect(await listRunningActivities(user)).toHaveLength(1)
  })

  test('starting again with the id of a deleted activity is refused with activity_deleted', async () => {
    const user = getTestUser()
    const id = randomUUID()
    await startActivity(user, { activity_type: 'meditation', id })
    await deleteActivity(user, id)

    const again = await startActivity(user, { activity_type: 'meditation', id })

    expect(again).toMatchObject({ error_code: 'activity_deleted', success: false })
    expect(await listRunningActivities(user)).toEqual([])
  })

  test('stopping twice answers the stopped activity unchanged', async () => {
    const user = getTestUser()
    const started = await startActivity(user, {
      activity_type: 'meditation',
      start_time: new Date('2026-12-06T09:00:00Z'),
    })
    const first = await stopActivity(user, started.id!, {}, undefined, new Date('2026-12-06T09:20:00Z'))

    const second = await stopActivity(user, started.id!, {}, undefined, new Date('2026-12-06T09:45:00Z'))

    expect(second).toEqual(first)
    expect((await getActivityById(user, started.id!))?.end_time).toEqual(new Date('2026-12-06T09:20:00Z'))
  })

  test('addActivity with an id stores the activity under that exact id', async () => {
    const user = getTestUser()
    const id = randomUUID()

    const added = await addActivity(user, {
      activity_type: 'meditation',
      end_time: new Date('2026-12-06T09:20:00Z'),
      id,
      start_time: new Date('2026-12-06T09:00:00Z'),
    })

    expect(added).toMatchObject({ id, success: true })
    expect((await getActivityById(user, id))?.activity_type).toBe('meditation')
  })

  describe('with a timer', () => {
    const TIMER_ID = randomUUID()
    const timer = {
      at_length: 'stop' as const,
      bells: [],
      count_in_s: 10,
      count_in_ticks: false,
      end_sound: { sound: 'bell' as const, strikes: 3 },
      id: TIMER_ID,
      length_s: 720,
      start_sound: { sound: 'gong' as const, strikes: 1 },
      vibrate: false,
    }

    let typeCount = 0
    const givenTimer = async (user: string): Promise<string> => {
      const name = `sit_${++typeCount}`
      await insertActivityTypeDefinition(user, { display_category: 'meditation', display_name: 'Sit', name })
      await updateActivityTypeDefinition(user, name, { timers: [timer] })
      return name
    }

    test("records the timer's facts in the data", async () => {
      const user = getTestUser()
      const sit = await givenTimer(user)
      const started = await startActivity(user, { activity_type: sit, timer_id: TIMER_ID })

      expect(started.success).toBe(true)
      expect((await getActivityById(user, started.id!))?.data).toEqual({
        in_progress: true,
        planned_length_s: 720,
        stops_at_length: true,
        timer_id: TIMER_ID,
      })
    })

    test('refuses a timer the type does not have', async () => {
      const user = getTestUser()
      await givenTimer(user)
      const id = randomUUID()

      const started = await startActivity(user, { activity_type: 'meditation', id, timer_id: TIMER_ID })

      expect(started.success).toBe(false)
      expect(await rowCount(user, id)).toBe(0)
    })

    test('the server stops an overdue timer at start + length', async () => {
      const user = getTestUser()
      const sit = await givenTimer(user)
      const start = new Date('2026-12-06T09:00:00Z')
      const started = await startActivity(user, { activity_type: sit, start_time: start, timer_id: TIMER_ID })
      const plain = await startActivity(user, {
        activity_type: sit,
        start_time: new Date('2026-12-06T08:00:00Z'),
      })
      expect(plain.success).toBe(true)

      expect(await stopOverdueTimers(user, undefined, new Date('2026-12-06T09:11:00Z'))).toEqual([])
      expect(await stopOverdueTimers(user, undefined, new Date('2026-12-06T10:00:00Z'))).toEqual([started.id])

      const stopped = await getActivityById(user, started.id!)
      expect(stopped?.end_time).toEqual(new Date('2026-12-06T09:12:00Z'))
      expect(stopped?.data).toMatchObject({ in_progress: false, timer_id: TIMER_ID })
      expect((await listRunningActivities(user)).map((a) => a.id)).toEqual([plain.id])
    })
  })
})
