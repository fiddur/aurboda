import type { ConfirmationProvider, ConfirmationResponse, OidcLoginResponse } from '@aurboda/api-spec'

import axios from 'axios'

import type { AuthState, NewSession } from '../../state/auth'

import { NO_ANSWER } from '../../components/ConfirmDialog/confirm-view'
import { codeFromHash, oidcErrorMessage } from '../../utils/oidc'
import { apiErrorText } from '../../utils/profile'

export const DONE = 'Done. You can close this tab and go back to where you were.'

export interface ConfirmTexts {
  notStartedHere: string
  notLinked: string
  otherAccount: (other: string) => string
}

/** For a tab of its own; the prompt is still open in another. */
export const NEW_TAB_TEXTS: ConfirmTexts = {
  notLinked:
    'That sign-in is not linked to your account. Close this tab and try again with the one you linked.',
  notStartedHere: 'This was not started in this browser. Close this tab and try again.',
  otherAccount: (other) =>
    `That sign-in belongs to the account ${other}. Close this tab and try again with yours.`,
}

/** For the tab of the prompt itself, which goes back to its page. */
export const SAME_TAB_TEXTS: ConfirmTexts = {
  notLinked: 'That sign-in is not linked to your account. Try again with the one you linked.',
  notStartedHere: 'This was not started in this browser. Try again.',
  otherAccount: (other) => `That sign-in belongs to the account ${other}. Try again with yours.`,
}

const FAILED = 'The sign-in did not succeed. Please try again.'

export type ConfirmStep =
  /**
   * The prompt's link: in a new tab with the prompt's id; with `here` the prompt's own tab went on, and goes
   * back to its page when done.
   */
  | { kind: 'start'; provider: string; prompt: string | null; here: boolean }
  /** Back from the provider. */
  | { kind: 'finish'; code: string }
  | { kind: 'refused'; text: string }

/** What the address asks of the page. */
export const confirmStep = (
  { search, hash }: Pick<Location, 'search' | 'hash'>,
  texts: ConfirmTexts,
): ConfirmStep => {
  const code = codeFromHash(hash)
  if (code) return { code, kind: 'finish' }
  const params = new URLSearchParams(search)
  const error = params.get('oidc_error')
  if (error) {
    return {
      kind: 'refused',
      text: error === 'not_linked' ? texts.notLinked : (oidcErrorMessage(error) ?? FAILED),
    }
  }
  const provider = params.get('provider')
  if (provider) {
    return { here: params.get('here') === '1', kind: 'start', prompt: params.get('prompt'), provider }
  }
  return { kind: 'refused', text: texts.notStartedHere }
}

export type ConfirmOutcome<T> = ({ ok: true } & T) | { ok: false; text: string }

const refused = (text: string) => ({ ok: false, text }) as const

const failureText = (error: unknown): string =>
  apiErrorText(
    axios.isAxiosError<{ error?: unknown } | undefined>(error) ? error.response?.data?.error : undefined,
    NO_ANSWER,
  )

export interface StartDeps {
  texts: ConfirmTexts
  stored: () => AuthState
  fetchConfirmation: () => Promise<Pick<ConfirmationResponse, 'providers'>>
  /** Told once the provider is known, before it is asked for its address. */
  onProvider: (displayName: string) => void
  start: (provider: ConfirmationProvider) => Promise<string>
}

/** The provider's sign-in page. Only one that is linked to the account is started, whatever the address says. */
export const startConfirming = async (
  id: string,
  { texts, stored, fetchConfirmation, onProvider, start }: StartDeps,
): Promise<ConfirmOutcome<{ url: string }>> => {
  if (!stored().token) return refused(texts.notStartedHere)
  try {
    const provider = (await fetchConfirmation()).providers.find((linked) => linked.id === id)
    if (!provider) return refused(texts.notLinked)
    onProvider(provider.display_name)
    return { ok: true, url: await start(provider) }
  } catch (error) {
    return refused(failureText(error))
  }
}

export interface FinishDeps {
  texts: ConfirmTexts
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
  { texts, exchange, stored, store }: FinishDeps,
): Promise<ConfirmOutcome<object>> => {
  if (!verifier || !stored().token) return refused(texts.notStartedHere)
  let answer: OidcLoginResponse
  try {
    answer = await exchange(code, verifier)
  } catch (error) {
    return refused(failureText(error))
  }
  const { is_admin, token, username } = answer
  if (!token || !username) return refused(answer.error ?? FAILED)
  const now = stored()
  if (!now.token) return refused(texts.notStartedHere)
  if (now.user !== username) return refused(texts.otherAccount(username))
  store({ is_admin, token, user: username })
  return { ok: true }
}
