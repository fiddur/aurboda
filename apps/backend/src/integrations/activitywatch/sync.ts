/**
 * ActivityWatch is a local desktop daemon — it cannot be pulled from a remote server.
 * Instead, a push agent on each device periodically sends batches of events to this endpoint.
 *
 * See docs/activitywatch.md for setup instructions.
 */
import type { ActivityWatchEvent, ActivityWatchSyncResult } from '@aurboda/api-spec'

import type { ProductivityRecord } from '../../db/types.ts'

import { withUserTransaction } from '../../db/connection.ts'
import {
  getScreentimeCategories,
  insertActivities,
  insertProductivity,
  upsertSyncState,
} from '../../db/index.ts'
import { buildScreentimeActivitySpans, spansToActivities } from '../../services/screentime-activities.ts'
import { categorizeRecords, compileRules } from '../../services/screentime-categories.ts'
import { ensureAllCategoriesHaveTypes } from '../../services/screentime-category-sync.ts'

// One INSERT ... ON CONFLICT cannot touch a row twice, so events that share the conflict key
// (start to the millisecond, app) are folded here; the longest is the latest heartbeat.
const recordsForEvents = (
  events: ActivityWatchEvent[],
  deviceName: string,
  isMobile: boolean,
): ProductivityRecord[] => {
  const byKey = new Map<string, ProductivityRecord>()
  for (const event of events) {
    const startTime = new Date(event.timestamp)
    const durationSec = Math.round(event.duration)
    const key = JSON.stringify([startTime.getTime(), event.app])
    const prior = byKey.get(key)
    if (prior && prior.duration_sec >= durationSec) continue
    byKey.set(key, {
      activity: event.app,
      category: undefined,
      device_name: deviceName,
      duration_sec: durationSec,
      end_time: new Date(startTime.getTime() + durationSec * 1000),
      is_mobile: isMobile,
      productivity: undefined,
      source: 'activitywatch',
      start_time: startTime,
      title: event.title || undefined,
    })
  }
  return [...byKey.values()]
}

/**
 * @param events - ActivityWatch events from aw-watcher-window or aw-watcher-android
 * @param deviceName - Hostname or user-configured device name (empty string for single-device setup)
 */
export const processActivityWatchEvents = async (
  user: string,
  events: ActivityWatchEvent[],
  deviceName: string,
  isMobile = false,
): Promise<ActivityWatchSyncResult> => {
  const records = recordsForEvents(events, deviceName, isMobile)
  return withUserTransaction(user, async (tx) => {
    const categories = await getScreentimeCategories(tx)
    if (categories.length > 0) {
      const compiledRules = compileRules(categories)
      categorizeRecords(records, compiledRules)
    }

    const recordsStored = await insertProductivity(tx, records)

    // Also create merged-span activities so screentime participates in the
    // unified activity pipeline (charts, queries, deduction rules).
    if (categories.length > 0) {
      // Ensure each category has its derived activity_type linked. Lazy
      // backfill: pre-link migration users hit this path on their first
      // sync after deploy and get their types created in depth order.
      await ensureAllCategoriesHaveTypes(user, categories, tx)
      const spans = buildScreentimeActivitySpans(records, categories)
      if (spans.length > 0) await insertActivities(tx, spansToActivities(spans))
    }

    const dataType = deviceName ? `productivity:${deviceName}` : 'productivity'
    await upsertSyncState(tx, {
      data_type: dataType,
      last_sync_time: new Date(),
      provider: 'activitywatch',
      status: 'idle',
    })

    return {
      device_name: deviceName,
      records_stored: recordsStored,
      status: 'success',
    }
  })
}
