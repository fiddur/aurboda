import type { ConfirmRequiredResponse } from '@aurboda/api-spec'
import type { AxiosError, AxiosResponse, InternalAxiosRequestConfig } from 'axios'

import { CONFIRM_REQUIRED_CODE } from '@aurboda/api-spec'
import axios from 'axios'

import type { AuthState, NewSession } from './auth'

declare module 'axios' {
  interface AxiosRequestConfig {
    /** The account whose session the request was sent with (`markSessionUser`). */
    confirm_user?: string
    /** Set on a request that is sent again: 1 with a token that was there already, 2 after a confirmation. */
    confirm_step?: 1 | 2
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
 * session and sends the request again. Requests refused meanwhile share one prompt. It first tries a
 * token this browser got since the request was sent, since another tab or request may have confirmed.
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
  let confirmed: NewSession | null = null

  const adopt = (session: NewSession) => {
    confirmed = session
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
    if (saved.token && saved.user === user && refused !== bearer(saved.token)) {
      if (current().token !== saved.token) store(saved)
      return saved.token
    }
    const { token } = current()
    return refused === bearer(token) ? undefined : token
  }

  const retry = async (
    refusal: Refusal,
    config: InternalAxiosRequestConfig,
    user: string,
  ): Promise<AxiosResponse> => {
    const send = (token: string, confirm_step: 1 | 2) =>
      resend({ ...config, confirm_step, headers: config.headers.concat({ Authorization: bearer(token) }) })

    const other = otherToken(user, config.headers.get('Authorization'))
    if (other) {
      const before = confirmed
      try {
        return await send(other, 1)
      } catch (error) {
        if (!isRefusal(error) || current().user !== user) throw error
      }
      if (confirmed && confirmed !== before && confirmed.user === user) return send(confirmed.token, 2)
    }

    const session = await confirm(user, refusal.response.data.error)
    if (session?.user !== user) throw cancelled(refusal)
    return send(session.token, 2)
  }

  return (error: unknown): Promise<AxiosResponse> | null => {
    if (!isRefusal(error) || !error.config || error.config.confirm_step) return null
    const { confirm_user } = error.config
    return confirm_user && confirm_user === current().user ? retry(error, error.config, confirm_user) : null
  }
}
