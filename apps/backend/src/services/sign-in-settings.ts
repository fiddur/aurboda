import type { SignInSettings, UpdateSignInSettingsBody } from '@aurboda/api-spec'

import type { CentralDb } from './central-db.ts'

type SettingsStore = Pick<CentralDb, 'getServerSetting' | 'setServerSetting'>

/** An absent setting reads as on: finding providers from the email is the default. */
export const readSignInSettings = async (
  centralDb: Pick<CentralDb, 'getServerSetting'>,
): Promise<SignInSettings> => ({
  dynamic_registration: (await centralDb.getServerSetting('oidc_dynamic_registration')) !== false,
})

export const updateSignInSettings = async (
  centralDb: SettingsStore,
  body: UpdateSignInSettingsBody,
): Promise<SignInSettings> => {
  if (body.dynamic_registration !== undefined) {
    await centralDb.setServerSetting('oidc_dynamic_registration', body.dynamic_registration)
  }
  return readSignInSettings(centralDb)
}

export interface SignInSettingsAdmin {
  read: () => Promise<SignInSettings>
  /** Changes the settings and records the change in the admin's own audit log. */
  update: (admin: string, body: UpdateSignInSettingsBody) => Promise<SignInSettings>
}

/** The admin's sign-in settings, shared by REST and MCP. */
export const createSignInSettingsAdmin = ({
  centralDb,
  audit,
}: {
  centralDb: SettingsStore
  audit: (admin: string, message: string, details: Record<string, unknown>) => Promise<void>
}): SignInSettingsAdmin => ({
  read: () => readSignInSettings(centralDb),
  update: async (admin, body) => {
    const before = await readSignInSettings(centralDb)
    const after = await updateSignInSettings(centralDb, body)
    if (before.dynamic_registration !== after.dynamic_registration) {
      await audit(
        admin,
        `Turned sign-in through providers found from the email ${after.dynamic_registration ? 'on' : 'off'}`,
        { dynamic_registration: after.dynamic_registration },
      )
    }
    return after
  },
})
