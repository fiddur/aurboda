import type {
  ApiToken,
  ApiTokenResponse,
  ApiTokensResponse,
  BaseResponse,
  CreateApiTokenBody,
  CreateApiTokenResponse,
  UpdateApiTokenBody,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'
import { apiErrorMessage } from './feed'

const authHeaders = () => ({ Authorization: `Bearer ${auth.value.token}` })

/** What a token is on a server from before scopes and expiry, which leaves these fields out of its answers. */
const UNLIMITED = {
  expired: false,
  expires_at: null,
  scopes: null,
  used_scopes: [],
  used_scopes_since: null,
} satisfies Partial<ApiToken>

const withDefaults = (token: ApiToken): ApiToken => ({ ...UNLIMITED, ...token })

const TOKEN_NOT_LIMITED =
  'The server is being updated and could not limit the token. Reload the page and try again.'

const instant = (iso: string | null | undefined): number | null => (iso ? Date.parse(iso) : null)

const isAsAsked = (token: ApiToken, { expires_at, scopes }: CreateApiTokenBody): boolean =>
  JSON.stringify(token.scopes) === JSON.stringify(scopes ?? null) &&
  instant(token.expires_at) === instant(expires_at)

export const listApiTokens = async (): Promise<ApiToken[]> => {
  const response = await axios.get<ApiTokensResponse>(`${API_URL}/auth/tokens`, { headers: authHeaders() })
  return response.data.tokens.map(withDefaults)
}

export const revokeApiToken = async (id: string): Promise<void> => {
  await axios.delete<BaseResponse>(`${API_URL}/auth/tokens/${encodeURIComponent(id)}`, {
    headers: authHeaders(),
  })
}

/**
 * Answers the secret, which is shown this once, with the token's listing. A server from before scopes and
 * expiry drops both and makes a token with full access: that one is revoked and never shown.
 */
export const createApiToken = async (body: CreateApiTokenBody): Promise<CreateApiTokenResponse> => {
  const response = await axios.post<CreateApiTokenResponse>(`${API_URL}/auth/tokens`, body, {
    headers: authHeaders(),
  })
  const created = withDefaults(response.data.api_token)
  if (!isAsAsked(created, body)) {
    await revokeApiToken(created.id).catch(() => {})
    throw new Error(TOKEN_NOT_LIMITED)
  }
  return { ...response.data, api_token: created }
}

/** A field left out is unchanged. */
export const updateApiToken = async (id: string, body: UpdateApiTokenBody): Promise<ApiToken> => {
  const response = await axios.patch<ApiTokenResponse>(
    `${API_URL}/auth/tokens/${encodeURIComponent(id)}`,
    body,
    { headers: authHeaders() },
  )
  return response.data.api_token
}

/** `apiErrorMessage`, which knows only what the server said, with the refusal of `createApiToken` as well. */
export const apiTokenErrorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message === TOKEN_NOT_LIMITED
    ? TOKEN_NOT_LIMITED
    : apiErrorMessage(error, fallback)
