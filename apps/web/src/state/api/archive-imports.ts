import type {
  ArchiveImportCheckResponse,
  ArchiveImportFileResponse,
  ArchiveImportFileResult,
  ArchiveImportItem,
  ArchiveImportItemsQuery,
  ArchiveImportItemsResponse,
  ArchiveImportRun,
  ArchiveImportRunResponse,
  ArchiveImportRunsResponse,
  ArchiveImportSource,
  ArchiveImportSourceInfo,
  ArchiveImportSourcesResponse,
  ImportArchiveFileBody,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

const headers = () => ({ Authorization: `Bearer ${auth.value.token}` })

export const fetchArchiveImportSources = async (): Promise<ArchiveImportSourceInfo[]> => {
  const response = await axios.get<ArchiveImportSourcesResponse>(`${API_URL}/archive-imports/sources`, {
    headers: headers(),
  })
  return response.data.data ?? []
}

export const fetchArchiveImports = async (params?: {
  source?: ArchiveImportSource
  limit?: number
}): Promise<ArchiveImportRun[]> => {
  const response = await axios.get<ArchiveImportRunsResponse>(`${API_URL}/archive-imports`, {
    headers: headers(),
    params,
  })
  return response.data.data ?? []
}

export const fetchArchiveImport = async (id: string): Promise<ArchiveImportRun> => {
  const response = await axios.get<ArchiveImportRunResponse>(`${API_URL}/archive-imports/${id}`, {
    headers: headers(),
  })
  return response.data.data!
}

export const fetchArchiveImportItems = async (
  id: string,
  params?: Partial<ArchiveImportItemsQuery>,
): Promise<ArchiveImportItem[]> => {
  const response = await axios.get<ArchiveImportItemsResponse>(`${API_URL}/archive-imports/${id}/items`, {
    headers: headers(),
    params,
  })
  return response.data.data ?? []
}

export const startArchiveImport = async (source: ArchiveImportSource): Promise<ArchiveImportRun> => {
  const response = await axios.post<ArchiveImportRunResponse>(
    `${API_URL}/archive-imports`,
    { source },
    { headers: headers() },
  )
  return response.data.data!
}

export const checkArchiveImportPaths = async (id: string, paths: string[]): Promise<string[]> => {
  const response = await axios.post<ArchiveImportCheckResponse>(
    `${API_URL}/archive-imports/${id}/check`,
    { paths },
    { headers: headers() },
  )
  return response.data.data?.needed ?? []
}

export const sendArchiveImportFile = async (
  id: string,
  body: ImportArchiveFileBody,
  signal?: AbortSignal,
): Promise<ArchiveImportFileResult> => {
  const response = await axios.post<ArchiveImportFileResponse>(
    `${API_URL}/archive-imports/${id}/files`,
    body,
    {
      headers: headers(),
      signal,
    },
  )
  return response.data.data!
}

export const completeArchiveImport = async (id: string): Promise<ArchiveImportRun> => {
  const response = await axios.post<ArchiveImportRunResponse>(
    `${API_URL}/archive-imports/${id}/complete`,
    {},
    { headers: headers() },
  )
  return response.data.data!
}
