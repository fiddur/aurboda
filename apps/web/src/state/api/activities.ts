import {
  isMusicScrobbleActivity,
  type ActivitiesQuery,
  type ActivitiesResponse,
  type ActivityFeatures,
  type JournalEntryRef,
  type RecentActivitiesData,
  type RecentActivitiesQuery,
  type RecentActivitiesResponse,
  type AddActivityBody,
  type AddActivityResponse,
  type ActivityTrackResponse,
  type ResyncActivityDetailResponse,
  type RunningActivitiesResponse,
  type StartActivityBody,
  type StopActivityBody,
  type UpdateActivityBody,
  type UpdateActivityResponse,
} from '@aurboda/api-spec'
import axios from 'axios'

import type { SaveOptions } from '../replacing'
import type { Activity, ActivityType, Scrobble } from './types'

import { API_URL } from '../../config'
import { auth } from '../auth'

export const fetchActivities = async (
  start: Date,
  end: Date,
  types?: ActivityType[],
  excludeTypes?: string[],
  dataFilter?: string,
  deductionRuleId?: string,
): Promise<Activity[]> => {
  const { token } = auth.value
  const params: ActivitiesQuery = {
    end: end.toISOString(),
    exclude_types: excludeTypes?.join(','),
    start: start.toISOString(),
    types: types?.join(','),
    ...(dataFilter ? { data_filter: dataFilter } : {}),
    ...(deductionRuleId ? { deduction_rule_id: deductionRuleId } : {}),
  }
  const response = await axios.get<ActivitiesResponse>(`${API_URL}/activities`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })

  return (response.data.data ?? []).map((activity) => ({
    ...activity,
    end_time: activity.end_time ? new Date(activity.end_time) : undefined,
    start_time: new Date(activity.start_time),
  }))
}

export const fetchRecentActivities = async (
  params: Partial<RecentActivitiesQuery>,
): Promise<RecentActivitiesData | null> => {
  const { token } = auth.value
  const response = await axios.get<RecentActivitiesResponse>(`${API_URL}/activities/recent`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })
  return response.data.data ?? null
}

/**
 * Fetch Last.fm scrobbles for the specified date range. Reads from the
 * activities table via `/activities?types=music_scrobble` — there is no
 * longer a dedicated `/lastfm/scrobbles` endpoint.
 */
export const fetchScrobbles = async (start: Date, end: Date): Promise<Scrobble[]> => {
  const activities = await fetchActivities(start, end, ['music_scrobble'])
  return activities.flatMap((a) => {
    if (!isMusicScrobbleActivity(a)) return []
    return [
      {
        album: a.data.album ?? '',
        artist: a.data.artist,
        recorded_at: a.start_time,
        track: a.data.track,
      },
    ]
  })
}

export const softDeleteActivity = async (id: string): Promise<void> => {
  const { token } = auth.value
  await axios.delete(`${API_URL}/activities/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
}

/**
 * PATCH a synced (e.g. Garmin) activity creates a new aurboda override row
 * with a different id; the response carries that new id so the caller can
 * navigate to it. Editing an aurboda or already-overridden activity returns
 * the same id back. Either way, the response's id is the row that ended up
 * holding the user's edits — undefined only on a degenerate empty-body PATCH
 * (the caller short-circuits before calling us in that case).
 */
export const updateActivity = async (
  id: string,
  body: UpdateActivityBody,
  options?: SaveOptions,
): Promise<{ id: string | undefined }> => {
  const { token } = auth.value
  const response = await axios.patch<UpdateActivityResponse>(`${API_URL}/activities/${id}`, body, {
    headers: { Authorization: `Bearer ${token}` },
    ...options,
  })
  return { id: response.data.data?.id }
}

export const restoreActivity = async (id: string): Promise<void> => {
  const { token } = auth.value
  await axios.post(
    `${API_URL}/activities/${id}/restore`,
    {},
    {
      headers: { Authorization: `Bearer ${token}` },
    },
  )
}

export interface ActivityDetailResult {
  activity: Activity & { features?: ActivityFeatures; journal_entries?: JournalEntryRef[] }
  referenced_rules?: Record<string, string>
}

export const fetchActivityById = async (id: string): Promise<ActivityDetailResult> => {
  const { token } = auth.value
  const response = await axios.get(`${API_URL}/activities/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
  })

  const d = response.data.data
  return {
    activity: {
      ...d,
      end_time: d.end_time ? new Date(d.end_time) : undefined,
      merged_end_time: d.merged_end_time ? new Date(d.merged_end_time) : undefined,
      merged_start_time: d.merged_start_time ? new Date(d.merged_start_time) : undefined,
      source_records: d.source_records,
      start_time: new Date(d.start_time),
    },
    referenced_rules: response.data.referenced_rules,
  }
}

export const fetchNearbyActivities = async (id: string, hours = 6): Promise<Activity[]> => {
  const { token } = auth.value
  const response = await axios.get(`${API_URL}/activities/${id}/nearby`, {
    headers: { Authorization: `Bearer ${token}` },
    params: { hours },
  })

  return response.data.data.map((d: Record<string, unknown>) => ({
    ...d,
    end_time: d.end_time ? new Date(d.end_time as string) : undefined,
    start_time: new Date(d.start_time as string),
  }))
}

export const mergeActivities = async (
  activityIds: string[],
  title?: string,
  notes?: string,
): Promise<Activity> => {
  const { token } = auth.value
  const response = await axios.post(
    `${API_URL}/activities/merge`,
    { activity_ids: activityIds, notes, title },
    { headers: { Authorization: `Bearer ${token}` } },
  )

  const d = response.data.data
  return {
    ...d,
    end_time: d.end_time ? new Date(d.end_time) : undefined,
    start_time: new Date(d.start_time),
  }
}

export const addActivity = async (body: AddActivityBody): Promise<AddActivityResponse> => {
  const { token } = auth.value
  const response = await axios.post<AddActivityResponse>(`${API_URL}/activities`, body, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

/** Activities still running (no end, `data.in_progress` true), newest first. */
export const fetchRunningActivities = async (): Promise<Activity[]> => {
  const { token } = auth.value
  const response = await axios.get<RunningActivitiesResponse>(`${API_URL}/activities/running`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return (response.data.data ?? []).map((activity) => ({
    ...activity,
    end_time: activity.end_time ? new Date(activity.end_time) : undefined,
    start_time: new Date(activity.start_time),
  }))
}

export const startActivity = async (body: StartActivityBody): Promise<AddActivityResponse> => {
  const { token } = auth.value
  const response = await axios.post<AddActivityResponse>(`${API_URL}/activities/start`, body, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const stopActivity = async (
  id: string,
  body: StopActivityBody = {},
): Promise<UpdateActivityResponse> => {
  const { token } = auth.value
  const response = await axios.post<UpdateActivityResponse>(
    `${API_URL}/activities/${encodeURIComponent(id)}/stop`,
    body,
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const resyncActivityDetail = async (activityId: string): Promise<ResyncActivityDetailResponse> => {
  const { token } = auth.value
  const response = await axios.post<ResyncActivityDetailResponse>(
    `${API_URL}/activities/${activityId}/resync-detail`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export interface TimedGpsPoint {
  lat: number
  lon: number
  time: Date
}

export interface ActivityTrackPoints {
  full_resolution: boolean
  /** Each point's `t`: seconds since the start of the row that owns the track, as segment cuts take them. */
  offsets_s: number[]
  points: TimedGpsPoint[]
}

/**
 * The activity's stored GPS track as timestamped fixes, or null when it has none. Times count
 * from the track's own `start_time`, which for an override is its target's start, not the page's.
 */
export const fetchActivityTrack = async (id: string): Promise<ActivityTrackPoints | null> => {
  const { token } = auth.value
  try {
    const response = await axios.get<ActivityTrackResponse>(
      `${API_URL}/activities/${encodeURIComponent(id)}/track`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
    const track = response.data.data
    if (!track) return null
    const origin = new Date(track.start_time).getTime()
    return {
      full_resolution: track.full_resolution,
      offsets_s: track.points.map((p) => p.t),
      points: track.points.map((p) => ({
        lat: p.lat,
        lon: p.lon,
        time: new Date(origin + p.t * 1000),
      })),
    }
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 404) return null
    throw error
  }
}

/**
 * A full-resolution track wins; a shape-only one has evenly spread synthetic
 * times, so the window's raw locations win over it unless there are none.
 */
export const pickActivityPoints = async (
  track: ActivityTrackPoints | null,
  loadRaw: () => Promise<TimedGpsPoint[]>,
): Promise<TimedGpsPoint[]> => {
  if (track?.full_resolution) return track.points
  const raw = await loadRaw()
  return raw.length > 0 || !track ? raw : track.points
}
