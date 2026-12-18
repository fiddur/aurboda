import type { LoginNextResponse, OidcDiscoverResponse, OidcPublicProvider } from '@aurboda/api-spec'

/** A passkey challenge lives five minutes on the server, so the autofill offer is renewed before that. */
export const PASSKEY_AUTOFILL_REFRESH_MS = 4 * 60 * 1000

/** How soon the autofill offer comes back after the visitor cancelled the browser's passkey prompt. */
export const PASSKEY_AUTOFILL_RETRY_MS = 1000

export const NO_PROVIDER_MESSAGE =
  'No sign-in provider was found for that address. Enter your username to sign in with a password.'

export const NO_PASSWORD_MESSAGE =
  'This server has no password sign-in. Use Sign in with passkey, or type your email to find your sign-in provider.'

export const ADD_LOGIN_METHOD_NOTICE =
  'This server is turning off password sign-in. Add a passkey or link a sign-in provider now. Your password keeps working until you have one of them.'

/** Where a password sign-in that must add another way in goes, instead of `next`. */
export const ADD_LOGIN_METHOD_PATH = '/settings?add_login_method=1#passkeys'

export const afterPasswordLogin = (next: string, addLoginMethod: boolean | undefined): string =>
  addLoginMethod ? ADD_LOGIN_METHOD_PATH : next

export type LoginNextAction =
  | { kind: 'password'; providers: OidcPublicProvider[] }
  | { kind: 'start_provider'; provider: OidcPublicProvider; login_hint?: string }
  | { kind: 'choose_provider'; providers: OidcPublicProvider[]; login_hint?: string }
  | { kind: 'no_provider' }
  | { kind: 'no_password' }

/** What the login page does with the answer of `POST /auth/login/next`. */
export const loginNextAction = (response: LoginNextResponse): LoginNextAction => {
  const providers = response.providers ?? []
  if (response.step === 'no_provider') return { kind: 'no_provider' }
  if (response.step === 'no_password') return { kind: 'no_password' }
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

export const SIGNUP_NEEDS_BROWSER_MESSAGE =
  'Signing up on this server needs a passkey or a sign-in provider. Update the app, or sign up in a browser.'

/** Whether nothing here can make the account: no password signup, no passkey and no provider. */
export const signupNeedsBrowser = ({
  passwordsOn,
  passkeyAvailable,
  providerAvailable,
}: {
  passwordsOn: boolean
  passkeyAvailable: boolean
  providerAvailable: boolean
}): boolean => !passwordsOn && !passkeyAvailable && !providerAvailable

export const passwordOnlySentence = (count: number): string =>
  count === 1 ? '1 account has only a password.' : `${count} accounts have only a password.`

export const PASSWORD_ONLY_KEEP_SENTENCE =
  'They keep signing in with it until they add a passkey or link a provider, and are asked to after each sign-in.'
