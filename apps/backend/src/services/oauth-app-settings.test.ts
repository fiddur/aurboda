import { describe, expect, it } from 'vitest'

import type { CentralDb } from './central-db.ts'

import {
  appCredentialsFromSettings,
  isOAuthAppConfigured,
  OAUTH_APP_SETTING_KEYS,
} from './oauth-app-settings.ts'

const centralDbWith = (settings: Record<string, string>) =>
  ({
    getServerSetting: async (key: string) => settings[key] ?? null,
  }) as unknown as Pick<CentralDb, 'getServerSetting'>

describe('appCredentialsFromSettings', () => {
  it('answers the provider app from its two settings', async () => {
    const db = centralDbWith({ dropbox_app_key: 'key', dropbox_app_secret: 'secret' })
    await expect(appCredentialsFromSettings(db, 'dropbox')()).resolves.toEqual({
      clientId: 'key',
      clientSecret: 'secret',
    })
  })

  it('answers null unless both are set', async () => {
    const db = centralDbWith({ dropbox_app_key: 'key' })
    await expect(appCredentialsFromSettings(db, 'dropbox')()).resolves.toBeNull()
    await expect(isOAuthAppConfigured(db, 'dropbox')).resolves.toBe(false)
    await expect(isOAuthAppConfigured(centralDbWith({}), 'withings')).resolves.toBe(false)
  })
})

describe('OAUTH_APP_SETTING_KEYS', () => {
  it('lists every provider setting', () => {
    expect(OAUTH_APP_SETTING_KEYS).toContain('withings_client_secret')
    expect(OAUTH_APP_SETTING_KEYS).toHaveLength(4)
  })
})
