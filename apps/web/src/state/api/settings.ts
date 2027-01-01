import type {
  BaseResponse,
  DeleteAccountBody,
  ExportDumpLinkResponse,
  UpdateSettingsInput,
  UserSettingsResponse,
} from '@aurboda/api-spec'

import axios from 'axios'

import type { SaveOptions } from '../replacing'

import { API_URL } from '../../config'
import { auth } from '../auth'

export const fetchUserSettings = async (): Promise<UserSettingsResponse> => {
  const { token } = auth.value
  const response = await axios.get<UserSettingsResponse>(`${API_URL}/user/settings`, {
    headers: { Authorization: `Bearer ${token}` },
  })

  return response.data
}

export const updateUserSettings = async (
  params: UpdateSettingsInput,
  options?: SaveOptions,
): Promise<UserSettingsResponse> => {
  const { token } = auth.value
  const response = await axios.patch<UserSettingsResponse>(`${API_URL}/user/settings`, params, {
    headers: { Authorization: `Bearer ${token}` },
    ...options,
  })

  return response.data
}

export const requestExportDumpLink = async (): Promise<ExportDumpLinkResponse> => {
  const { token } = auth.value
  const response = await axios.post<ExportDumpLinkResponse>(`${API_URL}/export/dump-link`, undefined, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

/** Permanently deletes the signed-in account. `confirm_username` must be its username. */
export const deleteMyAccount = async (body: DeleteAccountBody): Promise<void> => {
  const { token } = auth.value
  await axios.delete<BaseResponse>(`${API_URL}/account`, {
    data: body,
    headers: { Authorization: `Bearer ${token}` },
  })
}

export const uploadIcon = async (file: File): Promise<{ id: string; url: string }> => {
  const { token } = auth.value
  const formData = new FormData()
  formData.append('icon', file)
  const response = await axios.post<{ id: string; success: boolean; url: string }>(
    `${API_URL}/icons`,
    formData,
    { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'multipart/form-data' } },
  )
  return { id: response.data.id, url: response.data.url }
}

export const selectItemIcons = (settings: UserSettingsResponse): Record<string, string> =>
  settings.item_icons ?? {}
