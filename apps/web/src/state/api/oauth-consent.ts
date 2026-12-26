import type {
  BaseResponse,
  ConnectedApp,
  ConnectedAppsResponse,
  OAuthAuthorizationBody,
  OAuthAuthorizationResponse,
  OAuthClientInfoResponse,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

const authHeaders = () => ({ Authorization: `Bearer ${auth.value.token}` })

/** The MCP client or app asking to connect, as the consent page shows it. */
export const fetchOAuthClient = async (clientId: string): Promise<OAuthClientInfoResponse> => {
  const response = await axios.get<OAuthClientInfoResponse>(
    `${API_URL}/oauth/clients/${encodeURIComponent(clientId)}`,
    { headers: authHeaders() },
  )
  return response.data
}

/** Allows the client; answers where to send the browser, back to the client with its code. */
export const authorizeOAuthClient = async (
  body: OAuthAuthorizationBody,
): Promise<OAuthAuthorizationResponse> => {
  const response = await axios.post<OAuthAuthorizationResponse>(`${API_URL}/oauth/authorizations`, body, {
    headers: authHeaders(),
  })
  return response.data
}

export const listConnectedApps = async (): Promise<ConnectedApp[]> => {
  const response = await axios.get<ConnectedAppsResponse>(`${API_URL}/oauth/connections`, {
    headers: authHeaders(),
  })
  return response.data.apps
}

export const disconnectApp = async (clientId: string): Promise<void> => {
  await axios.delete<BaseResponse>(`${API_URL}/oauth/connections/${encodeURIComponent(clientId)}`, {
    headers: authHeaders(),
  })
}
