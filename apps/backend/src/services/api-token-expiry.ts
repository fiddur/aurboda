import type { ApiTokensApi, ExpiringApiToken } from './central-api-tokens.ts'
import type { Notifier, RaiseNotificationInput } from './notifications.ts'
import type { PgBoss } from './pg-boss.ts'

const QUEUE_NAME = 'api-token-expiry'

/** Hourly: the notice and the removal are days apart from the expiry, so a finer tick buys nothing. */
export const API_TOKEN_EXPIRY_CRON = '41 * * * *'

const DAY_MS = 86_400_000

/**
 * How far ahead the notice comes. A token made to live no longer than this gets none: the user has only
 * just chosen its expiry.
 */
export const API_TOKEN_NOTICE_DAYS = 3

export const API_TOKEN_NOTICE_USED_WITHIN_DAYS = 30

export const EXPIRED_API_TOKEN_RETENTION_DAYS = 30

const daysFrom = (now: Date, days: number): Date => new Date(now.getTime() + days * DAY_MS)

export const apiTokenExpiringKey = (id: string, expiresAt: string): string =>
  `api_token_expiring:${id}:${expiresAt}`

export const apiTokenExpiringNotice = (
  { expires_at, id, name }: Omit<ExpiringApiToken, 'username'>,
  now: Date,
): RaiseNotificationInput => {
  const expiresAt = expires_at.toISOString()
  const days = Math.ceil((expires_at.getTime() - now.getTime()) / DAY_MS)
  return {
    body: 'Whatever uses it stops working then. Create a new token in Settings to replace it.',
    data: { expires_at: expiresAt, token_id: id },
    dedupe_key: apiTokenExpiringKey(id, expiresAt),
    link: '/settings#api-tokens',
    title: `Your API token "${name}" expires ${days <= 1 ? 'within a day' : `in ${days} days`}`,
    type: 'api_token_expiring',
  }
}

export interface ApiTokenExpiryDeps {
  centralDb: Pick<ApiTokensApi, 'deleteApiTokensExpiredBefore' | 'listExpiringApiTokens'>
  raiseBestEffort: Notifier['raiseBestEffort']
  isDeletedUser: (user: string) => boolean
  now: () => Date
  log?: Pick<Console, 'error' | 'info'>
}

const raiseNotices = async (
  { centralDb, isDeletedUser, raiseBestEffort }: ApiTokenExpiryDeps,
  now: Date,
  log: Pick<Console, 'error'>,
): Promise<void> => {
  const tokens = await centralDb.listExpiringApiTokens({
    before: daysFrom(now, API_TOKEN_NOTICE_DAYS),
    minLifetimeMs: API_TOKEN_NOTICE_DAYS * DAY_MS,
    now,
    usedSince: daysFrom(now, -API_TOKEN_NOTICE_USED_WITHIN_DAYS),
  })
  for (const token of tokens) {
    if (isDeletedUser(token.username)) continue
    try {
      await raiseBestEffort(token.username, apiTokenExpiringNotice(token, now))
    } catch (error) {
      log.error(`⚠️ Could not tell ${token.username} that API token ${token.id} is about to expire:`, error)
    }
  }
}

/** One tick. The notices and the removal do not depend on each other, so a failure of one leaves the other. */
export const runApiTokenExpiry = async (deps: ApiTokenExpiryDeps): Promise<void> => {
  const now = deps.now()
  const log = deps.log ?? console
  try {
    await raiseNotices(deps, now, log)
  } catch (error) {
    log.error('⚠️ Could not list the API tokens about to expire:', error)
  }
  try {
    const removed = await deps.centralDb.deleteApiTokensExpiredBefore(
      daysFrom(now, -EXPIRED_API_TOKEN_RETENTION_DAYS),
    )
    if (removed > 0) log.info(`🧹 Removed ${removed} long-expired API token(s)`)
  } catch (error) {
    log.error('⚠️ Could not remove long-expired API tokens:', error)
  }
}

/**
 * Takes back the notice of an expiry that no longer holds. Its key is released, so that an expiry moved
 * away and back to the same instant is told again.
 */
export const clearApiTokenNotice =
  ({ reviseBestEffort }: Pick<Notifier, 'reviseBestEffort'>) =>
  async (user: string, id: string, expiresAt: string | null): Promise<void> => {
    if (expiresAt === null) return
    await reviseBestEffort(user, apiTokenExpiringKey(id, expiresAt), {
      mark_read: true,
      release_dedupe_key: true,
    })
  }

/* v8 ignore start -- requires real pg-boss instance */
export const createApiTokenExpiryScheduler = async (
  boss: PgBoss,
  deps: ApiTokenExpiryDeps,
): Promise<void> => {
  await boss.createQueue(QUEUE_NAME)
  await boss.schedule(QUEUE_NAME, API_TOKEN_EXPIRY_CRON)
  await boss.work(QUEUE_NAME, { batchSize: 1, pollingIntervalSeconds: 30 }, async () => {
    await runApiTokenExpiry(deps)
  })
  console.info(`🔑 API token expiry scheduled (${API_TOKEN_EXPIRY_CRON})`)
}
/* v8 ignore stop */
