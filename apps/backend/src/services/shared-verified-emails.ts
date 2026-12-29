import type { Queryable } from '../db/pool.ts'
import type { CentralDb } from './central-db.ts'
import type { Notifier, RaiseNotificationInput } from './notifications.ts'

const PENDING_NOTICES = 'withdrawn_email_verifications'

/**
 * One-off, marked as run by the index it ends with, after which an address can be verified by one account only. Of
 * the accounts that had verified the same one, the oldest keeps it; the others keep the address, unverified, and are
 * listed for `notifyWithdrawnEmailVerifications`. An account without a signup date is older than any with one.
 */
export const separateSharedVerifiedEmails = async (tx: Queryable): Promise<void> => {
  const index = await tx.query(`SELECT 1 WHERE to_regclass('user_accounts_verified_email') IS NOT NULL`)
  if (index.rows.length > 0) return
  // The version this one replaces may still be running, and must not verify an address before the index is there.
  await tx.query('LOCK TABLE user_accounts IN SHARE ROW EXCLUSIVE MODE')
  const withdrawn = await tx.query<{ address: string; username: string }>(
    `UPDATE user_accounts a SET email_verified_at = NULL
     FROM (
       SELECT username, row_number() OVER (
         PARTITION BY lower(email)
         ORDER BY created_at NULLS FIRST, inserted_at, email_verified_at, username
       ) AS age_rank
       FROM user_accounts WHERE email IS NOT NULL AND email_verified_at IS NOT NULL
     ) ranked
     WHERE ranked.username = a.username AND ranked.age_rank > 1
     RETURNING a.username, lower(a.email) AS address`,
  )
  if (withdrawn.rows.length > 0) {
    await tx.query(`INSERT INTO server_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`, [
      PENDING_NOTICES,
      JSON.stringify(withdrawn.rows.map(({ username }) => username).toSorted()),
    ])
    const addresses = new Set(withdrawn.rows.map(({ address }) => address)).size
    console.info(
      `📧 ${addresses} email address(es) were verified by more than one account: ${withdrawn.rows.length} newer account(s) no longer have theirs verified`,
    )
  }
  await tx.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS user_accounts_verified_email
     ON user_accounts (lower(email)) WHERE email_verified_at IS NOT NULL`,
  )
}

export const withdrawnVerificationNotification = (email: string): RaiseNotificationInput => ({
  body: `${email} is also the confirmed address of an older account on this server, and an address can belong to one account only. You sign in as before, but this account cannot be recovered by email until you give it another address and confirm that.`,
  data: { email },
  dedupe_key: `email_unconfirmed:${email}`,
  link: '/settings',
  title: 'Your email address is no longer confirmed',
  type: 'email_unconfirmed',
})

export interface WithdrawnVerificationDeps {
  centralDb: Pick<
    CentralDb,
    'getAccountByVerifiedEmail' | 'getServerSetting' | 'getUserAccount' | 'setServerSetting'
  >
  raise: Notifier['raise']
  log?: Pick<Console, 'error'>
}

/** Tells the accounts that lost their verification, each once; one that could not be told is tried at the next start. */
export const notifyWithdrawnEmailVerifications = async ({
  centralDb,
  raise,
  log = console,
}: WithdrawnVerificationDeps): Promise<void> => {
  const pending = (await centralDb.getServerSetting(PENDING_NOTICES)) ?? []
  if (pending.length === 0) return
  const failed: string[] = []
  for (const username of pending) {
    try {
      const account = await centralDb.getUserAccount(username)
      if (!account?.email || account.email_verified_at) continue
      // The account may have another address by now, or the older one may have given this one up.
      if (!(await centralDb.getAccountByVerifiedEmail(account.email))) continue
      await raise(username, withdrawnVerificationNotification(account.email))
    } catch (error) {
      log.error(`⚠️ Could not tell ${username} that their email address is no longer confirmed:`, error)
      failed.push(username)
    }
  }
  await centralDb.setServerSetting(PENDING_NOTICES, failed)
}
