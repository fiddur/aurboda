import type { ConfirmationProvider, ConfirmationResponse, OidcLoginResponse } from '@aurboda/api-spec'

import axios from 'axios'

import type { AuthState, NewSession } from '../../state/auth'

import { NO_ANSWER } from '../../components/ConfirmDialog/confirm-view'
import { codeFromHash, oidcErrorMessage } from '../../utils/oidc'
import { apiErrorText } from '../../utils/profile'

export const DONE = 'Done. You can close this tab and go back to where you were.'

export const NOT_STARTED_HERE = 'This was not started in this browser. Close this tab and try again.'

export const NOT_LINKED =
  'That sign-in is not linked to your account. Close this tab and try again with the one you linked.'

export const otherAccountText = (other: string): string =>
  `That sign-in belongs to the account ${other}. Close this tab and try again with yours.`

const FAILED = 'The sign-in did not succeed. Please try again.'

export type ConfirmStep =
  /** The prompt's link; with `here` the prompt's own tab went on, and goes back to its page when done. */
  | { kind: 'start'; provider: string; here: boolean }
  /** Back from the provider. */
  | { kind: 'finish'; code: string }
  | { kind: 'refused'; text: string }

/** What the address asks of the page. */
export const confirmStep = ({ search, hash }: Pick<Location, 'search' | 'hash'>): ConfirmStep => {
  const code = codeFromHash(hash)
  if (code) return { code, kind: 'finish' }
  const params = new URLSearchParams(search)
  const error = params.get('oidc_error')
  if (error) {
    return {
      kind: 'refused',
      text: error === 'not_linked' ? NOT_LINKED : (oidcErrorMessage(error) ?? FAILED),
    }
  }
  const provider = params.get('provider')
  if (provider) return { here: params.get('here') === '1', kind: 'start', provider }
  return { kind: 'refused', text: NOT_STARTED_HERE }
}

export type ConfirmOutcome<T> = ({ ok: true } & T) | { ok: false; text: string }

const refused = (text: string) => ({ ok: false, text }) as const

const failureText = (error: unknown): string =>
  apiErrorText(
    axios.isAxiosError<{ error?: unknown } | undefined>(error) ? error.response?.data?.error : undefined,
    NO_ANSWER,
  )

export interface StartDeps {
  stored: () => AuthState
  fetchConfirmation: () => Promise<Pick<ConfirmationResponse, 'providers'>>
  /** Told once the provider is known, before it is asked for its address. */
  onProvider: (displayName: string) => void
  start: (provider: ConfirmationProvider) => Promise<string>
}

/** The provider's sign-in page. Only one that is linked to the account is started, whatever the address says. */
export const startConfirming = async (
  id: string,
  { stored, fetchConfirmation, onProvider, start }: StartDeps,
): Promise<ConfirmOutcome<{ url: string }>> => {
  if (!stored().token) return refused(NOT_STARTED_HERE)
  try {
    const provider = (await fetchConfirmation()).providers.find((linked) => linked.id === id)
    if (!provider) return refused(NOT_LINKED)
    onProvider(provider.display_name)
    return { ok: true, url: await start(provider) }
  } catch (error) {
    return refused(failureText(error))
  }
}

export interface FinishDeps {
  exchange: (code: string, verifier: string) => Promise<OidcLoginResponse>
  /** What this browser holds now; another tab may have changed it since this page loaded. */
  stored: () => AuthState
  store: (session: NewSession) => void
}

/**
 * Trades the code for a session and stores it, but only in the place of one of the same account: a
 * page that confirms signs nobody in.
 */
export const finishConfirming = async (
  code: string,
  verifier: string | null,
  { exchange, stored, store }: FinishDeps,
): Promise<ConfirmOutcome<object>> => {
  if (!verifier || !stored().token) return refused(NOT_STARTED_HERE)
  let answer: OidcLoginResponse
  try {
    answer = await exchange(code, verifier)
  } catch (error) {
    return refused(failureText(error))
  }
  const { is_admin, token, username } = answer
  if (!token || !username) return refused(answer.error ?? FAILED)
  const now = stored()
  if (!now.token) return refused(NOT_STARTED_HERE)
  if (now.user !== username) return refused(otherAccountText(username))
  store({ is_admin, token, user: username })
  return { ok: true }
}
