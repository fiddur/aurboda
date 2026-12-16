import type {
  MediaArtistKindSetting,
  MediaArtistKindsResponse,
  MediaKind,
  MediaPlay as ApiMediaPlay,
  MediaPlayResponse,
  MediaPlaysQuery,
  MediaPlaysResponse,
  MediaSummary,
  MediaSummaryQuery,
  MediaSummaryResponse,
  SetMediaArtistKindBody,
  SetMediaArtistKindResponse,
  TopMedia,
  TopMediaQuery,
  TopMediaResponse,
} from '@aurboda/api-spec'

import axios from 'axios'

import type { MediaPlay } from './types'

import { API_URL } from '../../config'
import { auth } from '../auth'

const toMediaPlay = (play: ApiMediaPlay): MediaPlay => ({
  ...play,
  ended_at: play.ended_at ? new Date(play.ended_at) : undefined,
  started_at: new Date(play.started_at),
})

export const fetchMediaPlays = async (start: Date, end: Date): Promise<MediaPlay[]> => {
  const { token } = auth.value
  const params: Pick<MediaPlaysQuery, 'end' | 'start'> = {
    end: end.toISOString(),
    start: start.toISOString(),
  }
  const response = await axios.get<MediaPlaysResponse>(`${API_URL}/media/plays`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })
  return (response.data.data ?? []).map(toMediaPlay)
}

export const fetchMediaPlay = async (id: string): Promise<MediaPlay | null> => {
  const { token } = auth.value
  try {
    const response = await axios.get<MediaPlayResponse>(`${API_URL}/media/play`, {
      headers: { Authorization: `Bearer ${token}` },
      params: { id },
    })
    return response.data.data ? toMediaPlay(response.data.data) : null
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 404) return null
    throw error
  }
}

export const fetchTopMedia = async (query: TopMediaQuery): Promise<TopMedia | null> => {
  const response = await axios.get<TopMediaResponse>(`${API_URL}/media/plays/top`, {
    headers: { Authorization: `Bearer ${auth.value.token}` },
    params: query,
  })
  return response.data.data ?? null
}

export const fetchMediaSummary = async (
  query: Omit<MediaSummaryQuery, 'limit'> & { limit?: number },
): Promise<MediaSummary | null> => {
  const response = await axios.get<MediaSummaryResponse>(`${API_URL}/media/summary`, {
    headers: { Authorization: `Bearer ${auth.value.token}` },
    params: query,
  })
  return response.data.data ?? null
}

const ALL_TIME_START = '1970-01-01T00:00:00.000Z'

/** The artist's newest plays of all time, newest first. */
export const fetchLatestMediaPlays = async (artist: string, limit: number): Promise<MediaPlay[]> => {
  const params: MediaPlaysQuery = {
    artist,
    end: new Date().toISOString(),
    limit,
    order: 'desc',
    start: ALL_TIME_START,
  }
  const response = await axios.get<MediaPlaysResponse>(`${API_URL}/media/plays`, {
    headers: { Authorization: `Bearer ${auth.value.token}` },
    params,
  })
  return (response.data.data ?? []).map(toMediaPlay)
}

export const fetchMediaArtistKinds = async (): Promise<MediaArtistKindSetting[]> => {
  const response = await axios.get<MediaArtistKindsResponse>(`${API_URL}/media/artist-kinds`, {
    headers: { Authorization: `Bearer ${auth.value.token}` },
  })
  return (response.data.data ?? []).map(({ artist, kind }) => ({ artist, kind }))
}

export const setMediaArtistKind = async (
  artist: string,
  kind: MediaKind | null,
): Promise<MediaArtistKindSetting | null> => {
  const body: SetMediaArtistKindBody = { artist, kind }
  const response = await axios.put<SetMediaArtistKindResponse>(`${API_URL}/media/artist-kinds`, body, {
    headers: { Authorization: `Bearer ${auth.value.token}` },
  })
  return response.data.data ?? null
}
