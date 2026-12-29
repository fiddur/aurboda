import type {
  AddOidcProviderBody,
  DeleteOidcProviderResponse,
  BaseResponse,
  ConfirmationProvider,
  LoginNextBody,
  LoginNextResponse,
  OidcDiscoverResponse,
  OidcLinksResponse,
  OidcLoginResponse,
  OidcProvider,
  OidcProviderResponse,
  OidcProvidersResponse,
  OidcPublicProvider,
  OidcPublicProvidersResponse,
  OidcSignupBody,
  OidcSignupInfoResponse,
  OidcStartBody,
  OidcStartResponse,
  SignInSettings,
  SignInSettingsResponse,
  UpdateOidcProviderBody,
  UpdateSignInSettingsBody,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { isHttpUrl, rememberOidcVerifier } from '../../utils/oidc'
import { auth } from '../auth'

const authHeaders = () => ({ Authorization: `Bearer ${auth.value.token}` })

export const fetchOidcProviders = async (): Promise<OidcPublicProvider[]> => {
  const response = await axios.get<OidcPublicProvidersResponse>(`${API_URL}/auth/oidc/providers`)
  return response.data.providers
}

/** The provider's sign-in URL, after keeping the verifier the return page will need. Never anything but http(s). */
export const authorizationUrl = (data: OidcStartResponse): string => {
  if (!data.authorization_url || !data.verifier) {
    throw new Error(data.error ?? 'The sign-in could not be started')
  }
  if (!isHttpUrl(data.authorization_url)) {
    throw new Error('The sign-in provider gave an address that is not a web page')
  }
  rememberOidcVerifier(data.verifier)
  return data.authorization_url
}

/** The sign-in provider for an email the visitor typed, found from its domain. */
export const discoverOidcProvider = async (email: string): Promise<OidcDiscoverResponse> => {
  const response = await axios.post<OidcDiscoverResponse>(`${API_URL}/auth/oidc/discover`, { email })
  return response.data
}

/** How signing in goes on for the username or email typed in the one sign-in field. */
export const fetchLoginNext = async (identifier: string): Promise<LoginNextResponse> => {
  const body: LoginNextBody = { identifier }
  const response = await axios.post<LoginNextResponse>(`${API_URL}/auth/login/next`, body)
  return response.data
}

export const startOidcLogin = async (
  providerId: string,
  invitation?: string,
  loginHint?: string,
): Promise<string> => {
  const response = await axios.post<OidcStartResponse>(
    `${API_URL}/auth/oidc/${encodeURIComponent(providerId)}/start`,
    { ...(invitation ? { invitation } : {}), ...(loginHint ? { login_hint: loginHint } : {}) },
  )
  return authorizationUrl(response.data)
}

/** The sign-in of someone who is signed in already, which comes back to `/confirm/oidc`. */
export const startOidcConfirm = async ({
  id,
  login_hint,
}: Pick<ConfirmationProvider, 'id' | 'login_hint'>): Promise<string> => {
  const body: OidcStartBody = { confirm: true, ...(login_hint ? { login_hint } : {}) }
  const response = await axios.post<OidcStartResponse>(
    `${API_URL}/auth/oidc/${encodeURIComponent(id)}/start`,
    body,
  )
  return authorizationUrl(response.data)
}

export const startOidcLink = async (providerId: string, loginHint?: string): Promise<string> => {
  const response = await axios.post<OidcStartResponse>(
    `${API_URL}/account/oidc/${encodeURIComponent(providerId)}/link/start`,
    loginHint ? { login_hint: loginHint } : {},
    { headers: authHeaders() },
  )
  return authorizationUrl(response.data)
}

export const exchangeOidcCode = async (code: string, verifier: string): Promise<OidcLoginResponse> => {
  const response = await axios.post<OidcLoginResponse>(`${API_URL}/auth/oidc/exchange`, { code, verifier })
  return response.data
}

export const completeOidcLink = async (code: string, verifier: string): Promise<BaseResponse> => {
  const response = await axios.post<BaseResponse>(
    `${API_URL}/account/oidc/link/complete`,
    { code, verifier },
    { headers: authHeaders() },
  )
  return response.data
}

export const fetchOidcSignupInfo = async (code: string): Promise<OidcSignupInfoResponse> => {
  const response = await axios.get<OidcSignupInfoResponse>(`${API_URL}/auth/oidc/signup-info`, {
    params: { code },
  })
  return response.data
}

export const oidcSignup = async (body: OidcSignupBody): Promise<OidcLoginResponse> => {
  const response = await axios.post<OidcLoginResponse>(`${API_URL}/auth/oidc/signup`, body)
  return response.data
}

export const fetchOidcLinks = async (): Promise<OidcLinksResponse> => {
  const response = await axios.get<OidcLinksResponse>(`${API_URL}/account/oidc/links`, {
    headers: authHeaders(),
  })
  return response.data
}

export const unlinkOidc = async (id: string): Promise<void> => {
  await axios.delete(`${API_URL}/account/oidc/links/${encodeURIComponent(id)}`, { headers: authHeaders() })
}

export const fetchAdminOidcProviders = async (): Promise<OidcProvidersResponse> => {
  const response = await axios.get<OidcProvidersResponse>(`${API_URL}/admin/oidc-providers`, {
    headers: authHeaders(),
  })
  return response.data
}

export const addOidcProvider = async (body: AddOidcProviderBody): Promise<OidcProvider> => {
  const response = await axios.post<OidcProviderResponse>(`${API_URL}/admin/oidc-providers`, body, {
    headers: authHeaders(),
  })
  return response.data.provider
}

export const updateOidcProvider = async (id: string, body: UpdateOidcProviderBody): Promise<OidcProvider> => {
  const response = await axios.put<OidcProviderResponse>(
    `${API_URL}/admin/oidc-providers/${encodeURIComponent(id)}`,
    body,
    { headers: authHeaders() },
  )
  return response.data.provider
}

export const fetchSignInSettings = async (): Promise<SignInSettings> => {
  const response = await axios.get<SignInSettingsResponse>(`${API_URL}/admin/sign-in-settings`, {
    headers: authHeaders(),
  })
  return response.data.settings
}

export const updateSignInSettings = async (body: UpdateSignInSettingsBody): Promise<SignInSettings> => {
  const response = await axios.patch<SignInSettingsResponse>(`${API_URL}/admin/sign-in-settings`, body, {
    headers: authHeaders(),
  })
  return response.data.settings
}

export const deleteOidcProvider = async (id: string, force = false): Promise<DeleteOidcProviderResponse> => {
  const response = await axios.delete<DeleteOidcProviderResponse>(
    `${API_URL}/admin/oidc-providers/${encodeURIComponent(id)}`,
    { headers: authHeaders(), params: force ? { force: 'true' } : {} },
  )
  return response.data
}
