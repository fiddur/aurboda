import type { ConfirmRequiredResponse } from '@aurboda/api-spec'
import type { AxiosError, AxiosResponse, InternalAxiosRequestConfig } from 'axios'

import { CONFIRM_REQUIRED_CODE } from '@aurboda/api-spec'
import axios from 'axios'

import type { AuthState, NewSession } from './auth'

declare module 'axios' {
  interface AxiosRequestConfig {
    /** The account whose session the request was sent with (`markSessionUser`). */
    confirm_user?: string
    /** Set on a request that is sent again: a further refusal is not answered with a prompt of its own. */
    confirm_resent?: boolean
  }
}

type Refusal = AxiosError<ConfirmRequiredResponse> & { response: AxiosResponse<ConfirmRequiredResponse> }

export const CONFIRM_CANCELLED_MESSAGE = "Nothing was changed, since you did not confirm it's you."

const isRefusal = (error: unknown): error is Refusal =>
  axios.isAxiosError<Partial<ConfirmRequiredResponse> | undefined>(error) &&
  error.response?.status === 403 &&
  error.response.data?.code === CONFIRM_REQUIRED_CODE

const cancelled = (refusal: Refusal): Refusal => {
  refusal.message = CONFIRM_CANCELLED_MESSAGE
  refusal.response.data = { ...refusal.response.data, error: CONFIRM_CANCELLED_MESSAGE }
  return refusal
}

const bearer = (token: string | undefined) => `Bearer ${token}`

/**
 * A request interceptor. The account can change while a request is out; one that was refused must not
 * be sent again for the other account, and a token does not say whose it is.
 */
export const markSessionUser =
  (current: () => AuthState) =>
  (config: InternalAxiosRequestConfig): InternalAxiosRequestConfig => {
    const { token, user } = current()
    if (token && config.headers.get('Authorization') === bearer(token)) config.confirm_user ??= user
    return config
  }

export interface ConfirmRetryDeps {
  current: () => AuthState
  /** What this browser, or the app around an embedded page, holds; another tab may have changed it. */
  stored: () => AuthState
  embedded: () => boolean
  store: (state: AuthState) => void
  handBackToApp: (token: string) => void
  /** Shows the prompt; null when it was cancelled. */
  ask: (user: string, refusal: string) => Promise<NewSession | null>
  resend: (config: InternalAxiosRequestConfig) => Promise<AxiosResponse>
}

/**
 * For a request the server refused until the user confirms who they are: asks, takes over the new
 * session and sends the request again. Requests refused meanwhile share one prompt. It first tries
 * another token of this account that is at hand, since another tab or request may have confirmed.
 * Null for any other error.
 */
export const createConfirmRetry = ({
  current,
  stored,
  embedded,
  store,
  handBackToApp,
  ask,
  resend,
}: ConfirmRetryDeps) => {
  let asking: Promise<NewSession | null> | null = null
  /**
   * The last confirmed session, and the token the tab had then. A tab that still has that token did not
   * take the session over (see `adopt`) and uses it from here; signing out or in ends that.
   */
  let confirmed: (NewSession & { tabToken: string | undefined }) | null = null

  const adopt = (session: NewSession) => {
    confirmed = { ...session, tabToken: current().token }
    if (embedded()) {
      store(session)
      handBackToApp(session.token)
      return
    }
    // Another tab may have signed out or in to another account since: storing this would undo that.
    if (stored().user === session.user) store(session)
  }

  const confirm = (user: string, refusal: string): Promise<NewSession | null> => {
    asking ??= ask(user, refusal)
      .then((session) => {
        if (session?.user !== user || current().user !== user) return null
        adopt(session)
        return session
      })
      .finally(() => {
        asking = null
      })
    return asking
  }

  const otherToken = (user: string, refused: unknown): string | undefined => {
    const saved = stored()
    const { token } = current()
    const other = [
      saved.user === user ? saved.token : undefined,
      confirmed?.tabToken === token ? confirmed?.token : undefined,
      token,
    ].find((candidate) => candidate && refused !== bearer(candidate))
    if (other && other === saved.token && other !== token) store(saved)
    return other
  }

  /** Whether `token`, just tried, is of no use here: refused too, or of a session beside the tab's own that has ended. */
  const isSpent = (token: string, error: unknown): boolean =>
    isRefusal(error) ||
    (axios.isAxiosError(error) && error.response?.status === 401 && token !== current().token)

  const retry = async (
    refusal: Refusal,
    config: InternalAxiosRequestConfig,
    user: string,
  ): Promise<AxiosResponse> => {
    const send = (token: string) =>
      resend({
        ...config,
        confirm_resent: true,
        headers: config.headers.concat({ Authorization: bearer(token) }),
      })

    const other = otherToken(user, config.headers.get('Authorization'))
    if (other) {
      const before = confirmed
      try {
        return await send(other)
      } catch (error) {
        if (!isSpent(other, error) || current().user !== user) throw error
      }
      if (confirmed?.token === other) confirmed = null
      if (confirmed && confirmed !== before && confirmed.user === user) return send(confirmed.token)
    }

    const session = await confirm(user, refusal.response.data.error)
    if (session?.user !== user) throw cancelled(refusal)
    return send(session.token)
  }

  return (error: unknown): Promise<AxiosResponse> | null => {
    if (!isRefusal(error) || !error.config || error.config.confirm_resent) return null
    const { confirm_user } = error.config
    return confirm_user && confirm_user === current().user ? retry(error, error.config, confirm_user) : null
  }
}

export interface SessionWatchDeps {
  user: string
  /** The token the tab has as its prompt opens, which was refused. */
  refused: string | undefined
  /** What this browser holds; another tab may have changed it. */
  stored: () => AuthState
  isConfirmed: (token: string) => Promise<boolean>
  found: (session: NewSession) => void
  /** The server did not say whether a session is confirmed. The next look asks again. */
  unanswered: () => void
}

/**
 * For as long as a prompt is open: each look takes the session this browser has stored, and hands it to
 * `found` when another tab has confirmed it. A new token alone does not say so, since a session is also
 * renewed; the server is asked once for each. One that was replaced meanwhile, as by its own renewal,
 * is not handed over: the one in its place is looked at.
 */
export const createSessionWatch = ({
  user,
  refused,
  stored,
  isConfirmed,
  found,
  unanswered,
}: SessionWatchDeps): (() => Promise<void>) => {
  /** The tokens that are of no use here, or that the server is being asked about. */
  const passed = new Set([refused])

  const look = async (): Promise<void> => {
    const saved = stored()
    const { token } = saved
    if (!token || saved.user !== user || passed.has(token)) return
    passed.add(token)
    try {
      if (!(await isConfirmed(token))) return
    } catch {
      passed.delete(token)
      unanswered()
      return
    }
    passed.delete(token)
    if (stored().token !== token) return look()
    found({ ...saved, token, user })
  }
  return look
}
