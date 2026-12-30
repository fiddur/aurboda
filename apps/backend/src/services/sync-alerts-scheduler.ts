import type { PgBoss } from './pg-boss.ts'

import { auditError } from './audit-log.ts'

/** Hourly, on its own queue: the 5-minute sync tick runs every provider sync and can take minutes. */
export const SYNC_ALERTS_CRON = '7 * * * *'

/** Daily, apart from the hourly job: it reads the JSON of every Health Connect record of the last months. */
export const HEALTH_CONNECT_STREAM_ALERTS_CRON = '37 6 * * *'

const schedules = {
  'health-connect-stream-alerts': HEALTH_CONNECT_STREAM_ALERTS_CRON,
  'sync-alerts': SYNC_ALERTS_CRON,
}

export interface SyncAlertsSchedulerDeps {
  listUsers: () => Promise<string[]>
  raiseSyncAlerts: (user: string) => Promise<unknown>
  onUserError?: (user: string, error: unknown) => unknown
}

const auditUserError = (user: string, error: unknown) =>
  auditError(user, 'sync', 'Sync alerts check failed for user', { error: String(error) })

/** One tick over every user; one user's failure is audited and does not stop the others. Resolves to the users visited. */
export const runSyncAlerts = async (deps: SyncAlertsSchedulerDeps): Promise<number> => {
  const onUserError = deps.onUserError ?? auditUserError
  const users = await deps.listUsers()
  for (const user of users) {
    try {
      await deps.raiseSyncAlerts(user)
    } catch (error) {
      await onUserError(user, error)
    }
  }
  return users.length
}

/* v8 ignore start -- requires real pg-boss instance */
export const createSyncAlertsScheduler = async (
  boss: PgBoss,
  deps: SyncAlertsSchedulerDeps,
  queue: keyof typeof schedules = 'sync-alerts',
): Promise<void> => {
  const cron = schedules[queue]
  await boss.createQueue(queue)
  await boss.schedule(queue, cron)
  await boss.work(queue, { batchSize: 1, pollingIntervalSeconds: 60 }, async () => {
    await runSyncAlerts(deps)
  })
  console.info(`🔔 Sync alerts scheduler running: ${queue} (${cron})`)
}
/* v8 ignore stop */
