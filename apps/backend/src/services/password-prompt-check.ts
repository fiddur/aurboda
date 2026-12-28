import type { asksForPassword } from '../db/index.ts'

import { passwordNotAskedMessage, userDbName } from '../db/index.ts'

export interface PasswordPromptCheckDeps {
  asksForPassword: typeof asksForPassword
  listUsers: () => Promise<string[]>
  log?: Pick<Console, 'error' | 'warn'>
  /** The Postgres role the backend itself connects as (`PGUSER`), asked about while there is no account. */
  serviceRole: string | undefined
}

/**
 * Tells the operator at startup that password sign-in is refused, before anyone runs into it. Each
 * sign-in finds out for itself (`loginToUserDb`), so nothing depends on the answer.
 */
export const checkPasswordPrompt = async ({
  asksForPassword,
  listUsers,
  log = console,
  serviceRole,
}: PasswordPromptCheckDeps): Promise<void> => {
  try {
    const [account] = await listUsers()
    const [user, database] = account ? [account, userDbName(account)] : [serviceRole, 'postgres']
    if (!(await asksForPassword(user, database))) log.error(`⚠️ ${passwordNotAskedMessage(user)}`)
  } catch (error) {
    log.warn('⚠️ Could not check that PostgreSQL asks for passwords:', error)
  }
}
