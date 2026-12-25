import type { AccountEmailResponse } from '@aurboda/api-spec'

/** The token of an emailed link (`?token=…`), or null when the page was opened without one. */
export const linkToken = (query: Record<string, string | undefined>): string | null => {
  const token = query.token?.trim()
  return token ? token : null
}

/** Why a new password cannot be saved yet, or null when it can. */
export const newPasswordProblem = (password: string, confirm: string): string | null => {
  if (!password) return 'Enter a new password'
  if (password !== confirm) return 'The passwords do not match'
  return null
}

export type EmailState = Pick<AccountEmailResponse, 'email' | 'verified' | 'email_enabled'>

/** What the Settings email field says about its address. */
export const emailStatus = (state: EmailState | undefined): 'verified' | 'unverified' | null => {
  if (!state?.email) return null
  return state.verified ? 'verified' : 'unverified'
}

/** Whether to offer sending the verification link again: an unverified address on a server that sends mail. */
export const canResendVerification = (state: EmailState | undefined): boolean =>
  emailStatus(state) === 'unverified' && state?.email_enabled === true

/** From when the account can be recovered by email, while a change of address still holds that back. */
export const recoveryHoldText = (
  state: Pick<AccountEmailResponse, 'email' | 'recovery_available_at'> | undefined,
): string | null => {
  if (!state?.recovery_available_at) return null
  const from = new Date(state.recovery_available_at).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  return state.email
    ? `Can be used to recover the account from ${from}.`
    : `An address added now can be used to recover the account from ${from}.`
}

/** The path the "Sign in and add a new passkey" choice goes to. */
export const PASSKEY_RECOVERY_PATH = '/settings?recovered=passkey#passkeys'
