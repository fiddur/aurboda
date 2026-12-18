import type { LoginNextStep, OidcPublicProvider } from '@aurboda/api-spec'

import type { CentralDb } from './central-db.ts'
import type { OidcProviderRecord } from './central-oidc.ts'
import type { OidcDiscovery } from './oidc-discovery.ts'

export type LoginNextResult =
  | { step: Extract<LoginNextStep, 'password'>; providers: OidcPublicProvider[] }
  | { step: Extract<LoginNextStep, 'provider'>; providers: OidcPublicProvider[]; login_hint?: string }
  | { step: Extract<LoginNextStep, 'no_provider'> }

export interface LoginNextDeps {
  discovery: Pick<OidcDiscovery, 'discover'>
  store: Pick<CentralDb, 'getOidcProvider' | 'getPasswordLogin' | 'listOidcLinksForUser'>
  log?: Pick<Console, 'warn'>
}

export interface LoginNext {
  next: (identifier: string, clientKey?: string) => Promise<LoginNextResult>
}

export const publicProvider = (provider: OidcProviderRecord): OidcPublicProvider => ({
  allow_signup: provider.allow_signup,
  display_name: provider.display_name,
  id: provider.id,
  preset: provider.preset,
})

/**
 * The step after the one sign-in field. An email is only ever looked up for a provider on its
 * domain, never matched to an account. A username is: an unknown one and an account with only a
 * password answer alike, after the same queries; one with linked providers names them.
 */
export const createLoginNext = ({ discovery, store, log = console }: LoginNextDeps): LoginNext => {
  const fromEmail = async (email: string, clientKey?: string): Promise<LoginNextResult> => {
    try {
      const result = await discovery.discover(email, clientKey)
      if (result.status !== 'found') return { step: 'no_provider' }
      return { login_hint: email, providers: [publicProvider(result.provider)], step: 'provider' }
    } catch (error) {
      log.warn('⚠️ Finding the sign-in provider for an email failed:', error)
      return { step: 'no_provider' }
    }
  }

  const linkedProviders = async (username: string): Promise<OidcPublicProvider[]> => {
    const links = await store.listOidcLinksForUser(username)
    const ids = [...new Set(links.map((link) => link.provider_id))]
    const providers = await Promise.all(ids.map((id) => store.getOidcProvider(id)))
    return providers
      .filter((provider): provider is OidcProviderRecord => provider?.enabled === true)
      .map(publicProvider)
  }

  return {
    next: async (identifier, clientKey) => {
      const typed = identifier.trim()
      if (typed.includes('@')) return fromEmail(typed, clientKey)
      const [passwordLogin, providers] = await Promise.all([
        store.getPasswordLogin(typed),
        linkedProviders(typed),
      ])
      if (!passwordLogin && providers.length > 0) return { providers, step: 'provider' }
      return { providers, step: 'password' }
    },
  }
}
