import type { LoginNextStep, OidcPublicProvider } from '@aurboda/api-spec'

import type { CentralDb } from './central-db.ts'
import type { OidcProviderRecord } from './central-oidc.ts'
import type { OidcDiscovery } from './oidc-discovery.ts'

export type LoginNextResult =
  | { step: Extract<LoginNextStep, 'password'>; providers: OidcPublicProvider[] }
  | { step: Extract<LoginNextStep, 'provider'>; providers: OidcPublicProvider[]; login_hint?: string }
  | { step: Extract<LoginNextStep, 'no_provider'> }
  | { step: Extract<LoginNextStep, 'no_password'> }

export interface LoginNextDeps {
  discovery: Pick<OidcDiscovery, 'discover'>
  store: Pick<CentralDb, 'getOidcProvider' | 'getPasswordLogin' | 'listOidcLinksForUser'>
  /** The admin's switch; off, a password signs in only an account with no other way in. */
  passwordSignIn: () => Promise<boolean>
  /** Whether any account still has only a password. */
  anyPasswordOnly: () => Promise<boolean>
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
 * password answer alike, after the same queries; one with linked providers names them. With
 * passwords off, every username without linked providers gets the password step while any account
 * still relies on one, so the answer never tells which.
 */
export const createLoginNext = ({
  discovery,
  store,
  passwordSignIn,
  anyPasswordOnly,
  log = console,
}: LoginNextDeps): LoginNext => {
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
      const [passwordLogin, providers, passwordsOn] = await Promise.all([
        store.getPasswordLogin(typed),
        linkedProviders(typed),
        passwordSignIn(),
      ])
      if (passwordsOn) {
        if (!passwordLogin && providers.length > 0) return { providers, step: 'provider' }
        return { providers, step: 'password' }
      }
      if (providers.length > 0) return { providers, step: 'provider' }
      return (await anyPasswordOnly()) ? { providers, step: 'password' } : { step: 'no_password' }
    },
  }
}
