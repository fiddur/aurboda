/**
 * Nightly removal of followers on servers whose deliveries have failed for 30 days: every account
 * loses its followers there, accepted or pending, and gets an audit entry saying so.
 */
import type { FeedFollowerRecord } from '../db/index.ts'
import type { PgBoss } from './pg-boss.ts'

import { DEAD_HOST_AFTER_DAYS } from './central-federation-delivery.ts'

const QUEUE_NAME = 'federation-dead-server-sweep'

export const DEAD_SERVER_SWEEP_CRON = '29 3 * * *'

export interface DeadServerSweepDeps {
  listDeadHosts: () => Promise<string[]>
  listUsers: () => Promise<string[]>
  removeFollowersOnHost: (user: string, host: string) => Promise<Pick<FeedFollowerRecord, 'actor_uri'>[]>
  markFollowersRemoved: (host: string) => Promise<void>
  audit: (user: string, message: string, details: Record<string, unknown>) => Promise<unknown>
  logError?: (message: string, error: unknown) => void
}

/** A host is marked only when every account's removal succeeded; otherwise it is tried again the next night. */
export const removeFollowersOnDeadServers = async (
  deps: DeadServerSweepDeps,
): Promise<{ hosts: number; followers: number }> => {
  const hosts = await deps.listDeadHosts()
  if (hosts.length === 0) return { followers: 0, hosts: 0 }
  const logError = deps.logError ?? ((message, error) => console.error(message, error))
  const users = await deps.listUsers()
  let marked = 0
  let followers = 0
  for (const host of hosts) {
    let done = true
    for (const user of users) {
      try {
        const removed = await deps.removeFollowersOnHost(user, host)
        if (removed.length === 0) continue
        followers += removed.length
        await deps.audit(
          user,
          `Removed ${removed.length} follower(s) on ${host}: deliveries there have failed for ${DEAD_HOST_AFTER_DAYS} days`,
          { actor_uris: removed.map((row) => row.actor_uri), inbox_host: host, removed: removed.length },
        )
      } catch (error) {
        done = false
        logError(`⚠️ Could not remove followers on ${host} for ${user}:`, error)
      }
    }
    if (!done) continue
    await deps.markFollowersRemoved(host)
    marked += 1
  }
  return { followers, hosts: marked }
}

/* v8 ignore start -- requires real pg-boss instance */
export const createDeadServerSweepQueue = async (boss: PgBoss, deps: DeadServerSweepDeps): Promise<void> => {
  await boss.createQueue(QUEUE_NAME)
  await boss.schedule(QUEUE_NAME, DEAD_SERVER_SWEEP_CRON)
  await boss.work(QUEUE_NAME, { batchSize: 1, pollingIntervalSeconds: 60 }, async () => {
    const { followers, hosts } = await removeFollowersOnDeadServers(deps)
    console.info(`🪦 Removed ${followers} follower(s) on ${hosts} dead server(s)`)
  })
  console.info(`🪦 Dead server sweep scheduled (${DEAD_SERVER_SWEEP_CRON})`)
}
/* v8 ignore stop */
