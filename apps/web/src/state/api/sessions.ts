import type { SessionInfoResponse, SessionTokenResponse } from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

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

/** Ends every other session of the account; the token it answers replaces the one held, which no longer works. */
export const signOutEverywhere = async (): Promise<string> => {
  const { token } = auth.value
  const response = await axios.post<SessionTokenResponse>(
    `${API_URL}/auth/sessions/revoke-all`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  auth.value = { ...auth.value, token: response.data.token, token_renewed_at: Date.now() }
  return response.data.token
}
