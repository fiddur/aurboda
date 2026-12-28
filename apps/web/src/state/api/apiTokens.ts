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

const scopeSet = (scopes: readonly string[] | null | undefined): string | null =>
  scopes ? [...scopes].sort().join(' ') : null

const isAsAsked = (token: ApiToken, { expires_at, scopes }: CreateApiTokenBody): boolean =>
  scopeSet(token.scopes) === scopeSet(scopes) && instant(token.expires_at) === instant(expires_at)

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

/** The page sends no wrong scopes, so a server that finds them wrong is from before some of them. */
const isScopeUnknownThere = (error: unknown): boolean =>
  axios.isAxiosError<{ details?: { scopes?: unknown } }>(error) &&
  error.response?.data?.details?.scopes !== undefined

/** `apiErrorMessage`, which knows only what the server said, with the servers that cannot limit a token as asked. */
export const apiTokenErrorMessage = (error: unknown, fallback: string): string =>
  isScopeUnknownThere(error) || (error instanceof Error && error.message === TOKEN_NOT_LIMITED)
    ? TOKEN_NOT_LIMITED
    : apiErrorMessage(error, fallback)
