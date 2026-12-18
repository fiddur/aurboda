import type { SignInSettings, UpdateSignInSettingsBody } from '@aurboda/api-spec'

import type { CentralDb } from './central-db.ts'
import type { PasswordOnlyAccounts } from './password-only-accounts.ts'

type SettingsStore = Pick<CentralDb, 'getServerSetting' | 'setServerSetting'>

export type SignInSwitches = Omit<SignInSettings, 'password_only_accounts'>

export const PASSWORD_OFF_LOCKOUT_ERROR =
  'Add a passkey or link a sign-in provider to your own account first, so that turning passwords off cannot lock you out.'

/** An absent setting reads as on: both are the default. */
export const readSignInSettings = async (
  centralDb: Pick<CentralDb, 'getServerSetting'>,
): Promise<SignInSwitches> => {
  const [dynamic, password] = await Promise.all([
    centralDb.getServerSetting('oidc_dynamic_registration'),
    centralDb.getServerSetting('password_sign_in'),
  ])
  return { dynamic_registration: dynamic !== false, password_sign_in: password !== false }
}

export const readPasswordSignIn = async (centralDb: Pick<CentralDb, 'getServerSetting'>): Promise<boolean> =>
  (await centralDb.getServerSetting('password_sign_in')) !== false

export type SignInSettingsUpdate =
  | { ok: true; settings: SignInSettings }
  | { ok: false; status: 409; error: string }

export interface SignInSettingsAdmin {
  /** The settings, with every account's passkeys counted first so the count is exact. */
  read: () => Promise<SignInSettings>
  /** Changes the settings and records the change in the admin's own audit log. */
  update: (admin: string, body: UpdateSignInSettingsBody) => Promise<SignInSettingsUpdate>
}

/** The admin's sign-in settings, shared by REST and MCP. */
export const createSignInSettingsAdmin = ({
  centralDb,
  passwordOnly,
  audit,
}: {
  centralDb: SettingsStore
  passwordOnly: Pick<PasswordOnlyAccounts, 'countPasswordOnly' | 'hasOtherWayIn' | 'refreshPasskeyCounts'>
  audit: (admin: string, message: string, details: Record<string, unknown>) => Promise<void>
}): SignInSettingsAdmin => {
  const read = async (): Promise<SignInSettings> => {
    await passwordOnly.refreshPasskeyCounts()
    const [switches, passwordOnlyAccounts] = await Promise.all([
      readSignInSettings(centralDb),
      passwordOnly.countPasswordOnly(),
    ])
    return { ...switches, password_only_accounts: passwordOnlyAccounts }
  }

  return {
    read,
    update: async (admin, body) => {
      const before = await readSignInSettings(centralDb)
      if (body.password_sign_in === false && before.password_sign_in) {
        if (!(await passwordOnly.hasOtherWayIn(admin))) {
          return { error: PASSWORD_OFF_LOCKOUT_ERROR, ok: false, status: 409 }
        }
      }
      if (body.dynamic_registration !== undefined) {
        await centralDb.setServerSetting('oidc_dynamic_registration', body.dynamic_registration)
      }
      if (body.password_sign_in !== undefined) {
        await centralDb.setServerSetting('password_sign_in', body.password_sign_in)
      }
      const after = await read()
      if (before.dynamic_registration !== after.dynamic_registration) {
        await audit(
          admin,
          `Turned sign-in through providers found from the email ${after.dynamic_registration ? 'on' : 'off'}`,
          { dynamic_registration: after.dynamic_registration },
        )
      }
      if (before.password_sign_in !== after.password_sign_in) {
        await audit(admin, `Turned password sign-in ${after.password_sign_in ? 'on' : 'off'}`, {
          password_only_accounts: after.password_only_accounts,
          password_sign_in: after.password_sign_in,
        })
      }
      return { ok: true, settings: after }
    },
  }
}
