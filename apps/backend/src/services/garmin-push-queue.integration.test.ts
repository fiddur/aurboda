import * as PgBossModule from 'pg-boss'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'

import type { GarminLifecycleJob } from '../integrations/garmin/push-lifecycle.ts'
import type { GarminPushJob } from '../integrations/garmin/push.ts'
import type { PgBoss } from './pg-boss.ts'

import { createTestDatabase, type TestDatabase } from '../test/db-test-helper.ts'
import {
  createGarminPushQueue,
  GARMIN_LIFECYCLE_QUEUE,
  GARMIN_PUSH_QUEUE,
  type GarminPushQueue,
} from './garmin-push-queue.ts'

const SETUP_TIMEOUT = 120_000

describe('Garmin push queue', () => {
  let database: TestDatabase
  let boss: PgBoss
  let queue: GarminPushQueue
  const processed: GarminPushJob[] = []
  const lifecycleProcessed: GarminLifecycleJob[] = []
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })

  beforeAll(async () => {
    database = await createTestDatabase()
    boss = new PgBossModule.PgBoss(database.uri)
    await boss.start()
    queue = await createGarminPushQueue(boss, {
      lifecycle: async (job) => {
        lifecycleProcessed.push(job)
      },
      push: async (job) => {
        await gate
        processed.push(job)
      },
    })
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    release()
    await boss?.stop({ graceful: false })
    await database?.drop()
  })

  test('a connection notice has a queue of its own and is run by its own worker', async () => {
    await queue.enqueueLifecycle({ deregistration: true, user: 'alice' })

    const jobs = await boss.findJobs<GarminLifecycleJob>(GARMIN_LIFECYCLE_QUEUE)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ retryBackoff: true, retryLimit: 3 })
    const pushJobs = await boss.findJobs<Record<string, unknown>>(GARMIN_PUSH_QUEUE)
    expect(pushJobs.filter((job) => 'deregistration' in job.data)).toEqual([])

    await vi.waitFor(() => expect(lifecycleProcessed).toEqual([{ deregistration: true, user: 'alice' }]), {
      interval: 200,
      timeout: 30_000,
    })
  }, 60_000)

  test('keeps every job, even two alike for one user, and runs them all', async () => {
    const job = { records: [{ external_id: 'sd-1', type: 'dailies' }], user: 'alice' }
    await queue.enqueue(job)
    await queue.enqueue(job)
    await queue.enqueue({ records: [{ external_id: 'sl-1', type: 'sleeps' }], user: 'alice' })

    const jobs = await boss.findJobs(GARMIN_PUSH_QUEUE)
    expect(jobs).toHaveLength(3)

    release()
    await vi.waitFor(() => expect(processed).toHaveLength(3), { interval: 200, timeout: 30_000 })
    expect(processed.map((p) => p.records[0]?.external_id).sort()).toEqual(['sd-1', 'sd-1', 'sl-1'])
  }, 60_000)
})
