import type { LoginNextResponse, OidcDiscoverResponse, OidcPublicProvider } from '@aurboda/api-spec'

/** A passkey challenge lives five minutes on the server, so the autofill offer is renewed before that. */
export const PASSKEY_AUTOFILL_REFRESH_MS = 4 * 60 * 1000

/** How soon the autofill offer comes back after the visitor cancelled the browser's passkey prompt. */
export const PASSKEY_AUTOFILL_RETRY_MS = 1000

export const NO_PROVIDER_MESSAGE =
  'No sign-in provider was found for that address. Enter your username to sign in with a password.'

export type LoginNextAction =
  | { kind: 'password'; providers: OidcPublicProvider[] }
  | { kind: 'start_provider'; provider: OidcPublicProvider; login_hint?: string }
  | { kind: 'choose_provider'; providers: OidcPublicProvider[]; login_hint?: string }
  | { kind: 'no_provider' }

/** What the login page does with the answer of `POST /auth/login/next`. */
export const loginNextAction = (response: LoginNextResponse): LoginNextAction => {
  const providers = response.providers ?? []
  if (response.step === 'no_provider') return { kind: 'no_provider' }
  if (response.step === 'provider' && providers.length > 0) {
    const login_hint = response.login_hint || undefined
    return providers.length === 1
      ? { kind: 'start_provider', login_hint, provider: providers[0] }
      : { kind: 'choose_provider', login_hint, providers }
  }
  return { kind: 'password', providers }
}

/** The provider that takes over a signup for the email typed, or null when the form goes on. */
export const signupProviderForEmail = (
  discovered: OidcDiscoverResponse | null | undefined,
): OidcPublicProvider | null =>
  discovered?.found === true && discovered.provider?.allow_signup === true ? discovered.provider : null

/** Whether a WebAuthn ceremony ended because it was aborted (by a newer one or by the page). */
export const isAbortedCeremony = (error: unknown): boolean => {
  const e = error as { name?: unknown; code?: unknown } | null | undefined
  return e?.code === 'ERROR_CEREMONY_ABORTED' || e?.name === 'AbortError'
}
