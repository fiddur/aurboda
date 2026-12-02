import type {
  OAuthAuthorizationBody,
  OAuthAuthorizationResponse,
  OAuthClientInfoResponse,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

const authHeaders = () => ({ Authorization: `Bearer ${auth.value.token}` })

/** The MCP client asking to connect, as the consent page shows it. */
export const fetchOAuthClient = async (clientId: string): Promise<OAuthClientInfoResponse> => {
  const response = await axios.get<OAuthClientInfoResponse>(
    `${API_URL}/oauth/clients/${encodeURIComponent(clientId)}`,
    { headers: authHeaders() },
  )
  return response.data
}

/** Allows the MCP client; answers where to send the browser, back to the client with its code. */
export const authorizeOAuthClient = async (
  body: OAuthAuthorizationBody,
): Promise<OAuthAuthorizationResponse> => {
  const response = await axios.post<OAuthAuthorizationResponse>(`${API_URL}/oauth/authorizations`, body, {
    headers: authHeaders(),
  })
  return response.data
}
