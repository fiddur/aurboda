import type { CentralDb } from './central-db.ts'
import type { OidcProviderRecord } from './central-oidc.ts'

export interface LinkedProvider {
  provider: OidcProviderRecord
  /** The email stored on the account's link to it, the oldest that has one. */
  email: string | null
}

/** The enabled sign-in providers an account is linked to, each once however many links it has there. */
export const enabledLinkedProviders = async (
  store: Pick<CentralDb, 'getOidcProvider' | 'listOidcLinksForUser'>,
  username: string,
): Promise<LinkedProvider[]> => {
  const links = await store.listOidcLinksForUser(username)
  const ids = [...new Set(links.map((link) => link.provider_id))]
  const providers = await Promise.all(ids.map((id) => store.getOidcProvider(id)))
  return providers
    .filter((provider): provider is OidcProviderRecord => provider?.enabled === true)
    .map((provider) => ({
      email: links.find((link) => link.provider_id === provider.id && link.email)?.email ?? null,
      provider,
    }))
}
