import type {
  AccountEmailResponse,
  BaseResponse,
  ChangePasswordBody,
  ChangePasswordResponse,
  RecoveryCompleteBody,
  RecoveryCompleteResponse,
  RecoveryRequestResponse,
  RemovePasswordBody,
  SendEmailVerificationResponse,
  UpdateAccountEmailBody,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'
import { replaceSession } from './sessions'

export const fetchMyEmail = async (): Promise<AccountEmailResponse> => {
  const { token } = auth.value
  const response = await axios.get<AccountEmailResponse>(`${API_URL}/account/email`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const updateMyEmail = async (body: UpdateAccountEmailBody): Promise<AccountEmailResponse> => {
  const { token } = auth.value
  const response = await axios.put<AccountEmailResponse>(`${API_URL}/account/email`, body, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const sendEmailVerification = async (): Promise<SendEmailVerificationResponse> => {
  const { token } = auth.value
  const response = await axios.post<SendEmailVerificationResponse>(
    `${API_URL}/account/email/verification`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

/** Public: the token from the emailed link is the credential. */
export const verifyEmailToken = async (token: string): Promise<BaseResponse> => {
  const response = await axios.post<BaseResponse>(`${API_URL}/account/email/verify`, { token })
  return response.data
}

export const requestAccountRecovery = async (identifier: string): Promise<RecoveryRequestResponse> => {
  const response = await axios.post<RecoveryRequestResponse>(`${API_URL}/account/recovery/request`, {
    identifier,
  })
  return response.data
}

/** Uses a recovery link and signs in: the answer is a session token like `/login`'s. */
export const completeAccountRecovery = async (
  body: RecoveryCompleteBody,
): Promise<RecoveryCompleteResponse> => {
  const response = await axios.post<RecoveryCompleteResponse>(`${API_URL}/account/recovery/complete`, body)
  return response.data
}

/** Typing the password confirmed the new session for this, so it no longer answers a prompt (`confirmed_for`). */
const keepSignedIn = (user: string | undefined, token: string) =>
  replaceSession(user, { confirmed_for: undefined, token, token_renewed_at: undefined })

/**
 * Changes the password and ends every other session; the answer's token replaces the one held, which
 * no longer works.
 */
export const changeMyPassword = async (body: ChangePasswordBody): Promise<ChangePasswordResponse> => {
  const { token, user } = auth.value
  const response = await axios.post<ChangePasswordResponse>(`${API_URL}/account/password`, body, {
    headers: { Authorization: `Bearer ${token}` },
  })
  keepSignedIn(user, response.data.token)
  return response.data
}

/** Removes the password and ends every other session, like a change; the answer's token replaces the one held. */
export const removeMyPassword = async (body: RemovePasswordBody): Promise<ChangePasswordResponse> => {
  const { token, user } = auth.value
  const response = await axios.delete<ChangePasswordResponse>(`${API_URL}/account/password`, {
    data: body,
    headers: { Authorization: `Bearer ${token}` },
  })
  keepSignedIn(user, response.data.token)
  return response.data
}
