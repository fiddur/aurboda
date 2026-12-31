import type { OidcLink } from '@aurboda/api-spec'

import type { PasskeyAdvice } from '../utils/password-advice'

import { isUsableLink } from '../utils/oidc'

/** Why the form cannot be sent yet, or null when it can. */
export const passwordFormError = (current: string, next: string, repeat: string): string | null => {
  if (!current || !next) return 'Fill in the current and the new password.'
  if (next !== repeat) return 'The new passwords do not match.'
  return null
}

export const passwordChangedMessage = (embedded: boolean, appKeepsSession: boolean): string => {
  const base =
    'Password changed. Every other device and browser was signed out; passkeys, linked sign-in providers, API tokens and MCP connections keep working.'
  if (!embedded) return `${base} The Android app was signed out too.`
  return appKeepsSession
    ? `${base} The app stays signed in.`
    : `${base} The app will ask you to sign in again with the new password.`
}

export const passwordRemovedMessage = (embedded: boolean, appKeepsSession: boolean): string => {
  const base =
    'Password removed. Sign in with your passkeys and sign-in providers from now on. Every other device and browser was signed out.'
  if (!embedded) return base
  return appKeepsSession
    ? `${base} The app stays signed in.`
    : `${base} The app will ask you to sign in again.`
}

/** Whether the account has a password and another way in, so that it can remove the password. */
export const canRemovePassword = (
  links: { links: Pick<OidcLink, 'provider_enabled'>[]; login_methods: number } | undefined,
  passkeys: unknown[] | undefined,
): boolean => {
  if (!links || !passkeys) return false
  const others = links.links.filter(isUsableLink).length + passkeys.length
  return others > 0 && links.login_methods > others
}

/** `passkeys` is undefined while the list loads and when it could not be read. */
export const passkeyAdvice = (passkeys: unknown[] | undefined): PasskeyAdvice => {
  if (!passkeys) return 'unavailable'
  return passkeys.length > 0 ? 'has' : 'offer'
}
