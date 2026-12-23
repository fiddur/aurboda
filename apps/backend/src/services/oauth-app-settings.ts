import type { CentralDb } from './central-db.ts'
import type { OAuth2CredentialGetter } from './oauth2-client.ts'

/** The server settings that hold each OAuth data source's app: its client id (Dropbox: app key) and secret. */
export const OAUTH_APP_SETTINGS = {
  dropbox: ['dropbox_app_key', 'dropbox_app_secret'],
  wahoo: ['wahoo_client_id', 'wahoo_client_secret'],
  withings: ['withings_client_id', 'withings_client_secret'],
} as const

export type OAuthAppProvider = keyof typeof OAUTH_APP_SETTINGS

/** Every setting key of `OAUTH_APP_SETTINGS`, for the admin settings update. */
export const OAUTH_APP_SETTING_KEYS = Object.values(OAUTH_APP_SETTINGS).flat()

/** Reads the provider's app credentials from the server settings on each call; null unless both are set. */
export const appCredentialsFromSettings =
  (centralDb: Pick<CentralDb, 'getServerSetting'>, provider: OAuthAppProvider): OAuth2CredentialGetter =>
  async () => {
    const [idKey, secretKey] = OAUTH_APP_SETTINGS[provider]
    const [clientId, clientSecret] = await Promise.all([
      centralDb.getServerSetting(idKey),
      centralDb.getServerSetting(secretKey),
    ])
    return clientId && clientSecret ? { clientId, clientSecret } : null
  }

export const isOAuthAppConfigured = async (
  centralDb: Pick<CentralDb, 'getServerSetting'>,
  provider: OAuthAppProvider,
): Promise<boolean> => (await appCredentialsFromSettings(centralDb, provider)()) !== null
