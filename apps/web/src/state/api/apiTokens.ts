import type {
  ApiToken,
  ApiTokensResponse,
  BaseResponse,
  CreateApiTokenBody,
  CreateApiTokenResponse,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

const authHeaders = () => ({ Authorization: `Bearer ${auth.value.token}` })

export const listApiTokens = async (): Promise<ApiToken[]> => {
  const response = await axios.get<ApiTokensResponse>(`${API_URL}/auth/tokens`, { headers: authHeaders() })
  return response.data.tokens
}

/** Answers the secret, which is shown this once, with the token's listing. */
export const createApiToken = async (name: string): Promise<CreateApiTokenResponse> => {
  const body: CreateApiTokenBody = { name }
  const response = await axios.post<CreateApiTokenResponse>(`${API_URL}/auth/tokens`, body, {
    headers: authHeaders(),
  })
  return response.data
}

export const revokeApiToken = async (id: string): Promise<void> => {
  await axios.delete<BaseResponse>(`${API_URL}/auth/tokens/${encodeURIComponent(id)}`, {
    headers: authHeaders(),
  })
}
