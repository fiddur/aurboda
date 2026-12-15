import type { MessageQueue, MessageQueueEnqueueOptions, MessageQueueListenOptions } from '@fedify/fedify'

import { type PgBoss, PGBOSS_SCHEMA } from '../pg-boss.ts'
import { runOrderedWorker } from './ordered-worker.ts'

export type PgBossQueueClient = Pick<
  PgBoss,
  'createQueue' | 'deleteJob' | 'getDb' | 'getQueue' | 'insert' | 'send'
>

type SqlExecutor = Pick<ReturnType<PgBoss['getDb']>, 'executeSql'>

export interface PgBossMessageQueueOptions {
  pollingIntervalSeconds?: number
  localConcurrency?: number
  logWarn?: (message: string, error: unknown) => void
}

export interface FetchedJob {
  id: string
  data: object
}

const DEFAULT_POLLING_INTERVAL_SECONDS = 2
const DEFAULT_LOCAL_CONCURRENCY = 4
// A job is deleted as soon as its handler is done. The retention only clears what a process that died
// mid-job, or a failed delete, left behind, which still carries the sender's private key.
const LEFTOVER_JOB_RETENTION_SECONDS = 60 * 60
// The partitioned parent of every queue's table; with `name =` the planner prunes to the queue's own.
const PARENT_JOB_TABLE = 'job'
const TABLE_NAME = /^[a-z0-9_]+$/

/**
 * Fedify owns the retry policy: a failed delivery is re-enqueued by Fedify with its own delay, so the
 * pg-boss job itself is never retried (retry limit 0) and a delivery is never retried twice over.
 * An `orderingKey` becomes a pg-boss group, and a job is handed out only as the oldest due job of its
 * group while none of the group is active, in every process (see `fetchGroupHeads`).
 */
const JOB_OPTIONS = { retryLimit: 0 } as const

const delaySeconds = (options?: MessageQueueEnqueueOptions): number | undefined => {
  const ms = options?.delay?.total('millisecond') ?? 0
  return ms > 0 ? ms / 1000 : undefined
}

const groupOf = (options?: MessageQueueEnqueueOptions) =>
  options?.orderingKey ? { group: { id: options.orderingKey } } : {}

/**
 * Claims up to `limit` jobs, each the head of its group: no other job of the group is active (and
 * not past its expiry), and none older is due. The check is a plain read inside the claiming
 * statement, so a row lock held elsewhere hides nothing from it and two jobs of one group never come
 * out of one statement. pg-boss's own group limits are applied after the fetch, in memory or within
 * a batch, and so let a newer job overtake an older one.
 *
 * A handler still running in a live process past its job's expiry (15 minutes) no longer holds its
 * group, so the next job of the group can start beside it.
 *
 * Across processes, a delayed retry that falls due in the instant between two concurrent fetch
 * snapshots can still start beside a newer job of its group; closing that would need a transaction
 * or an advisory lock that `executeSql` cannot hold.
 */
export const fetchGroupHeads = async (
  db: SqlExecutor,
  table: string,
  name: string,
  limit: number,
): Promise<FetchedJob[]> => {
  if (!TABLE_NAME.test(table)) throw new Error(`Unexpected pg-boss job table name: ${table}`)
  const jobs = `${PGBOSS_SCHEMA}.${table}`
  const { rows } = await db.executeSql(
    `WITH next AS (
       SELECT j.id FROM ${jobs} j
       WHERE j.name = $1 AND j.state < 'active' AND j.start_after < now()
         AND (j.group_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM ${jobs} o
           WHERE o.name = j.name AND o.group_id = j.group_id AND o.id <> j.id
             AND ((o.state = 'active' AND o.started_on + o.expire_seconds * interval '1 second' > now())
               OR (o.state < 'active' AND o.start_after < now() AND (o.created_on, o.id) < (j.created_on, j.id)))))
       ORDER BY j.created_on, j.id
       LIMIT $2
       FOR UPDATE SKIP LOCKED)
     UPDATE ${jobs} j SET state = 'active', started_on = now(),
       retry_count = CASE WHEN j.started_on IS NOT NULL THEN j.retry_count + 1 ELSE j.retry_count END
     FROM next WHERE j.name = $1 AND j.id = next.id
     RETURNING j.id, j.data`,
    [name, limit],
  )
  return rows as FetchedJob[]
}

/** A Fedify `MessageQueue` over one pg-boss queue; the queue is created before the adapter is returned. */
export const createPgBossMessageQueue = async (
  boss: PgBossQueueClient,
  name: string,
  options: PgBossMessageQueueOptions = {},
): Promise<MessageQueue> => {
  const logWarn = options.logWarn ?? console.warn
  await boss.createQueue(name, { ...JOB_OPTIONS, deleteAfterSeconds: LEFTOVER_JOB_RETENTION_SECONDS })
  const table = (await boss.getQueue(name))?.table ?? PARENT_JOB_TABLE
  return {
    enqueue: async (message: unknown, enqueueOptions?: MessageQueueEnqueueOptions) => {
      const startAfter = delaySeconds(enqueueOptions)
      await boss.send(name, message as object, {
        ...JOB_OPTIONS,
        ...(startAfter == null ? {} : { startAfter }),
        ...groupOf(enqueueOptions),
      })
    },
    enqueueMany: async (messages: readonly unknown[], enqueueOptions?: MessageQueueEnqueueOptions) => {
      if (messages.length === 0) return
      const startAfter = delaySeconds(enqueueOptions)
      const jobOptions = {
        ...JOB_OPTIONS,
        ...(startAfter == null ? {} : { startAfter }),
        ...groupOf(enqueueOptions),
      }
      if (enqueueOptions?.orderingKey) {
        // Rows of one insert share `created_on`, and their order would fall to a random uuid.
        for (const message of messages) await boss.send(name, message as object, jobOptions)
        return
      }
      await boss.insert(
        name,
        messages.map((data) => ({ ...jobOptions, data: data as object })),
      )
    },
    listen: async (
      handler: (message: unknown) => Promise<void> | void,
      listenOptions?: MessageQueueListenOptions,
    ) => {
      const signal = listenOptions?.signal
      if (signal?.aborted) return
      await runOrderedWorker<FetchedJob>({
        concurrency: options.localConcurrency ?? DEFAULT_LOCAL_CONCURRENCY,
        fetch: (limit) => fetchGroupHeads(boss.getDb(), table, name, limit),
        logWarn,
        pollingIntervalMs: (options.pollingIntervalSeconds ?? DEFAULT_POLLING_INTERVAL_SECONDS) * 1000,
        run: async (job) => {
          try {
            await handler(job.data)
          } catch (error) {
            logWarn(`⚠️ A ${name} job failed:`, error)
          } finally {
            await boss
              .deleteJob(name, job.id)
              .catch((error: unknown) => logWarn(`⚠️ Could not delete a finished ${name} job:`, error))
          }
        },
        ...(signal == null ? {} : { signal }),
      })
    },
    nativeRetrial: false,
  }
}
