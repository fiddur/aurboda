import type { SessionInfoResponse, SessionTokenResponse } from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { isEmbedded } from '../../embed'
import { auth, type AuthState, storedAuth } from '../auth'
import { leaveEndedSession } from '../leave-session'

export const getSession = async (): Promise<SessionInfoResponse> => {
  const response = await axios.get<SessionInfoResponse>(`${API_URL}/auth/session`, {
    headers: { Authorization: `Bearer ${auth.value.token}` },
  })
  return response.data
}

/** Swaps `token` for a renewable one; the caller stores the answer. */
export const renewSessionToken = async (token: string): Promise<string> => {
  const response = await axios.post<SessionTokenResponse>(
    `${API_URL}/auth/session/renew`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data.token
}

/**
 * Takes over the session that ended the one `user` asked with. Not when the account changed since, here or in
 * another tab: that would undo it.
 */
export const replaceSession = (
  user: string | undefined,
  session: Pick<AuthState, 'token' | 'token_renewed_at'> & Partial<Pick<AuthState, 'confirmed_for'>>,
): void => {
  if (auth.value.user !== user) return
  if (!isEmbedded() && storedAuth().user !== user) return leaveEndedSession()
  auth.value = { ...auth.value, ...session }
}

/** Ends every other session of the account; the token it answers replaces the one held, which no longer works. */
export const signOutEverywhere = async (): Promise<string> => {
  const { token, user } = auth.value
  const response = await axios.post<SessionTokenResponse>(
    `${API_URL}/auth/sessions/revoke-all`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  replaceSession(user, { token: response.data.token, token_renewed_at: Date.now() })
  return response.data.token
}
