/**
 * The Oura API's tags and sessions mapped to what the sync's processing takes, without the client, so the data export
 * import maps them the same way.
 */

import type { OuraTagWithComment } from './client.ts'

/** The longest heart rate window asked for at once; a window Oura refuses with a 400 is asked for in two halves. */
export const HEART_RATE_WINDOW_DAYS = 30

/** An enhanced tag as `/v2/usercollection/enhanced_tag` answers it. */
export type OuraTag = {
  id: string
  tag_type_code: string | null
  start_time: string
  end_time: string
  custom_name: string | null
  comment: string | null
}

/** A session as `/v2/usercollection/session` answers it. */
export type OuraSession = {
  id: string
  end_datetime: string
  start_datetime: string
  type: string
  heart_rate: unknown
  heart_rate_variability: unknown
  mood: string
  motion_count: unknown
}

/** The tag as the sync processes it, named by the user's mapping of its code, its custom name, or its code. */
export const ouraTagWithComment = (
  tag: OuraTag,
  tagMappings?: Record<string, string>,
): OuraTagWithComment => {
  const code = tag.tag_type_code || undefined
  const mapped = code !== undefined && tagMappings && code in tagMappings ? tagMappings[code] : undefined
  const fromCode = mapped === undefined && !tag.custom_name && code !== undefined
  return {
    comment: tag.comment ?? undefined,
    end_time: tag.end_time ? new Date(tag.end_time) : undefined,
    external_id: tag.id,
    source: 'oura',
    start_time: new Date(tag.start_time),
    tag: mapped ?? (tag.custom_name || code || 'unknown'),
    tag_key: tag.tag_type_code ?? undefined,
    ...(fromCode ? { tag_from_code: true } : {}),
  }
}

/** The session as the sync processes it. */
export const ouraSessionRecord = (session: OuraSession) => ({
  endTime: new Date(session.end_datetime),
  heartRate: session.heart_rate,
  hrv: session.heart_rate_variability,
  id: session.id,
  mood: session.mood,
  motion: session.motion_count,
  startTime: new Date(session.start_datetime),
  type: session.type,
})
