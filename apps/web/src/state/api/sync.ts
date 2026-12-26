import type {
  BaseResponse,
  LinkNextcloudContactsBody,
  LinkNextcloudContactsResponse,
  AuthActionResponse,
  CompleteOAuthBody,
  ConnectGarminPersonalKeyBody,
  DropboxFolderResponse,
  DropboxSyncResponse,
  DropboxSyncStatusResponse,
  GarminLoginResponse,
  OAuthConnectUrlResponse,
  GarminSyncResponse,
  GarminSyncStatusResponse,
  OuraSyncResponse,
  OuraSyncStatusResponse,
  StravaSyncResponse,
  StravaSyncStatusResponse,
  GravlSyncResponse,
  GravlSyncStatusResponse,
  HomeAssistantEntitiesResponse,
  HomeAssistantSyncResponse,
  HomeAssistantSyncStatusResponse,
  NextcloudCalendarsResponse,
  NextcloudConnectionResponse,
  NextcloudContactsResponse,
  NextcloudDisconnectResponse,
  NextcloudFilesFolderResponse,
  NextcloudFoldersResponse,
  NextcloudLoginPollResponse,
  NextcloudLoginResponse,
  NextcloudSyncResponse,
  NextcloudSyncStatusResponse,
  SetDropboxFolderBody,
  SetNextcloudCalendarsBody,
  SetNextcloudFilesFolderBody,
  StartNextcloudLoginBody,
  SyncWeatherBody,
  WahooSyncResponse,
  WahooSyncStatusResponse,
  WeatherSyncResponse,
  WeatherSyncStatusResponse,
  WithingsPushSubscribeResponse,
  WithingsSyncResponse,
  WithingsSyncStatusResponse,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

export const fetchActivityWatchStatus = async (): Promise<{ last_sync_time: string | null }[]> => {
  const { token } = auth.value
  const response = await axios.get<{
    success: boolean
    states?: { last_sync_time: string | null }[]
  }>(`${API_URL}/sync/activitywatch/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data.states ?? []
}

export const getOuraConnectUrl = async (): Promise<string> => {
  const { token } = auth.value
  const response = await axios.get<{ success: boolean; url: string }>(`${API_URL}/auth/oura/connect`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data.url
}

export const disconnectOura = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/oura/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const syncOura = async (fullResync?: boolean): Promise<OuraSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<OuraSyncResponse>(
    `${API_URL}/sync/oura`,
    { full_resync: fullResync },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const fetchOuraSyncStatus = async (): Promise<OuraSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<OuraSyncStatusResponse>(`${API_URL}/sync/oura/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const connectGarmin = async (email: string, password: string): Promise<GarminLoginResponse> => {
  const { token } = auth.value
  const response = await axios.post<GarminLoginResponse>(
    `${API_URL}/auth/garmin/login`,
    { email, password },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const verifyGarminMfa = async (mfaCode: string): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/garmin/mfa`,
    { mfa_code: mfaCode },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const disconnectGarmin = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/garmin/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const connectGarminPersonalKey = async (
  apiKey: string,
  expiresAt: string,
): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const body: ConnectGarminPersonalKeyBody = { api_key: apiKey, expires_at: expiresAt }
  const response = await axios.post<AuthActionResponse>(`${API_URL}/auth/garmin/personal-key`, body, {
    headers: { Authorization: `Bearer ${token}` },
    validateStatus: () => true,
  })
  return response.data
}

export const disconnectGarminPersonalKey = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/garmin/personal-key/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const getGarminOAuthConnectUrl = async (): Promise<string> => {
  const { token } = auth.value
  const response = await axios.get<OAuthConnectUrlResponse>(`${API_URL}/auth/garmin/oauth/connect`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!response.data.url) throw new Error(response.data.error ?? 'Garmin sign-in is not available')
  return response.data.url
}

export type OAuthProvider = 'dropbox' | 'garmin' | 'gravl' | 'oura' | 'strava' | 'wahoo' | 'withings'

/** Where each provider's connect, complete and disconnect routes live. */
const OAUTH_BASE_PATHS: Record<OAuthProvider, string> = {
  dropbox: '/auth/dropbox',
  garmin: '/auth/garmin/oauth',
  gravl: '/auth/gravl',
  oura: '/auth/oura',
  strava: '/auth/strava',
  wahoo: '/auth/wahoo',
  withings: '/auth/withings',
}

/** The provider's authorization page to send the browser to. */
export const getOAuthConnectUrl = async (provider: OAuthProvider, providerName: string): Promise<string> => {
  const { token } = auth.value
  const response = await axios.get<OAuthConnectUrlResponse>(
    `${API_URL}${OAUTH_BASE_PATHS[provider]}/connect`,
    {
      headers: { Authorization: `Bearer ${token}` },
      validateStatus: () => true,
    },
  )
  if (!response.data.url) throw new Error(response.data.error ?? `${providerName} sign-in is not available`)
  return response.data.url
}

/** Finishes a sign-in the provider's callback handed to the page, as the signed-in user. */
export const completeOAuth = async (
  provider: OAuthProvider,
  code: string,
  state: string,
): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const body: CompleteOAuthBody = { code, state }
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}${OAUTH_BASE_PATHS[provider]}/complete`,
    body,
    { headers: { Authorization: `Bearer ${token}` }, validateStatus: () => true },
  )
  return response.data
}

export const disconnectOAuth = async (provider: OAuthProvider): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}${OAUTH_BASE_PATHS[provider]}/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const disconnectGarminOAuth = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/garmin/oauth/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const syncGarmin = async (fullResync?: boolean): Promise<GarminSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<GarminSyncResponse>(
    `${API_URL}/sync/garmin`,
    { full_resync: fullResync },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const fetchGarminSyncStatus = async (): Promise<GarminSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<GarminSyncStatusResponse>(`${API_URL}/sync/garmin/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const getStravaConnectUrl = async (): Promise<string> => {
  const { token } = auth.value
  const response = await axios.get<{ success: boolean; url: string }>(`${API_URL}/auth/strava/connect`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data.url
}

export const disconnectStrava = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/strava/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const syncStrava = async (fullResync?: boolean): Promise<StravaSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<StravaSyncResponse>(
    `${API_URL}/sync/strava`,
    { full_resync: fullResync },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const fetchStravaSyncStatus = async (): Promise<StravaSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<StravaSyncStatusResponse>(`${API_URL}/sync/strava/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const getGravlConnectUrl = async (): Promise<string> => {
  const { token } = auth.value
  const response = await axios.get<{ success: boolean; url: string }>(`${API_URL}/auth/gravl/connect`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data.url
}

export const disconnectGravl = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/gravl/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const syncGravl = async (fullResync?: boolean): Promise<GravlSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<GravlSyncResponse>(
    `${API_URL}/sync/gravl`,
    { full_resync: fullResync },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const fetchGravlSyncStatus = async (): Promise<GravlSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<GravlSyncStatusResponse>(`${API_URL}/sync/gravl/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const subscribeWithingsPush = async (): Promise<WithingsPushSubscribeResponse> => {
  const { token } = auth.value
  const response = await axios.post<WithingsPushSubscribeResponse>(
    `${API_URL}/auth/withings/subscribe`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const syncHomeAssistant = async (fullResync?: boolean): Promise<HomeAssistantSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<HomeAssistantSyncResponse>(
    `${API_URL}/sync/home-assistant`,
    { full_resync: fullResync },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const fetchHomeAssistantSyncStatus = async (): Promise<HomeAssistantSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<HomeAssistantSyncStatusResponse>(`${API_URL}/sync/home-assistant/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const fetchHomeAssistantEntities = async (): Promise<HomeAssistantEntitiesResponse> => {
  const { token } = auth.value
  const response = await axios.get<HomeAssistantEntitiesResponse>(`${API_URL}/home-assistant/entities`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const syncWeather = async (body: SyncWeatherBody = {}): Promise<WeatherSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<WeatherSyncResponse>(`${API_URL}/sync/weather`, body, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const fetchWeatherSyncStatus = async (): Promise<WeatherSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<WeatherSyncStatusResponse>(`${API_URL}/sync/weather/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const fetchDropboxFolder = async (): Promise<DropboxFolderResponse> => {
  const { token } = auth.value
  const response = await axios.get<DropboxFolderResponse>(`${API_URL}/dropbox/folder`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const updateDropboxFolder = async (folderPath: string): Promise<DropboxFolderResponse> => {
  const { token } = auth.value
  const body: SetDropboxFolderBody = { folder_path: folderPath }
  const response = await axios.put<DropboxFolderResponse>(`${API_URL}/dropbox/folder`, body, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const fetchNextcloudConnection = async (): Promise<NextcloudConnectionResponse> => {
  const { token } = auth.value
  const response = await axios.get<NextcloudConnectionResponse>(`${API_URL}/nextcloud`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const startNextcloudLogin = async (serverUrl: string): Promise<NextcloudLoginResponse> => {
  const { token } = auth.value
  const body: StartNextcloudLoginBody = { server_url: serverUrl }
  const response = await axios.post<NextcloudLoginResponse>(`${API_URL}/nextcloud/login`, body, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const pollNextcloudLogin = async (): Promise<NextcloudLoginPollResponse> => {
  const { token } = auth.value
  const response = await axios.post<NextcloudLoginPollResponse>(
    `${API_URL}/nextcloud/login/poll`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const disconnectNextcloud = async (): Promise<NextcloudDisconnectResponse> => {
  const { token } = auth.value
  const response = await axios.delete<NextcloudDisconnectResponse>(`${API_URL}/nextcloud`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const fetchNextcloudCalendars = async (): Promise<NextcloudCalendarsResponse> => {
  const { token } = auth.value
  const response = await axios.get<NextcloudCalendarsResponse>(`${API_URL}/nextcloud/calendars`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const updateNextcloudCalendars = async (hrefs: string[]): Promise<NextcloudCalendarsResponse> => {
  const { token } = auth.value
  const body: SetNextcloudCalendarsBody = { hrefs }
  const response = await axios.put<NextcloudCalendarsResponse>(`${API_URL}/nextcloud/calendars`, body, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const fetchNextcloudContacts = async (): Promise<NextcloudContactsResponse> => {
  const { token } = auth.value
  const response = await axios.get<NextcloudContactsResponse>(`${API_URL}/nextcloud/contacts`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const linkNextcloudContacts = async (
  body: LinkNextcloudContactsBody,
): Promise<LinkNextcloudContactsResponse> => {
  const { token } = auth.value
  const response = await axios.post<LinkNextcloudContactsResponse>(
    `${API_URL}/nextcloud/contacts/links`,
    body,
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const unlinkNextcloudContact = async (personId: string): Promise<void> => {
  const { token } = auth.value
  await axios.delete<BaseResponse>(`${API_URL}/nextcloud/contacts/links/${encodeURIComponent(personId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
}

export const fetchNextcloudFilesFolder = async (): Promise<NextcloudFilesFolderResponse> => {
  const { token } = auth.value
  const response = await axios.get<NextcloudFilesFolderResponse>(`${API_URL}/nextcloud/files/folder`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const updateNextcloudFilesFolder = async (
  folderPath: string | null,
): Promise<NextcloudFilesFolderResponse> => {
  const { token } = auth.value
  const body: SetNextcloudFilesFolderBody = { folder_path: folderPath }
  const response = await axios.put<NextcloudFilesFolderResponse>(`${API_URL}/nextcloud/files/folder`, body, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const fetchNextcloudFolders = async (path: string): Promise<NextcloudFoldersResponse> => {
  const { token } = auth.value
  const response = await axios.get<NextcloudFoldersResponse>(`${API_URL}/nextcloud/files/folders`, {
    headers: { Authorization: `Bearer ${token}` },
    params: { path },
  })
  return response.data
}

interface ProviderSyncResponses {
  dropbox: DropboxSyncResponse
  nextcloud: NextcloudSyncResponse
  wahoo: WahooSyncResponse
  withings: WithingsSyncResponse
}

interface ProviderSyncStatusResponses {
  dropbox: DropboxSyncStatusResponse
  nextcloud: NextcloudSyncStatusResponse
  wahoo: WahooSyncStatusResponse
  withings: WithingsSyncStatusResponse
}

export type SyncProvider = keyof ProviderSyncResponses

export const syncProvider = async <P extends SyncProvider>(
  provider: P,
  body: { full_resync?: boolean } = {},
): Promise<ProviderSyncResponses[P]> => {
  const { token } = auth.value
  const response = await axios.post<ProviderSyncResponses[P]>(`${API_URL}/sync/${provider}`, body, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const fetchProviderSyncStatus = async <P extends SyncProvider>(
  provider: P,
): Promise<ProviderSyncStatusResponses[P]> => {
  const { token } = auth.value
  const response = await axios.get<ProviderSyncStatusResponses[P]>(`${API_URL}/sync/${provider}/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}
