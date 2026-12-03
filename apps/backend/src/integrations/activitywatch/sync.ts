import type { ActivityWatchEvent, ActivityWatchSyncResult } from '@aurboda/api-spec'

import type { ProductivityRecord } from '../../db/types.ts'

import { withUserTransaction } from '../../db/connection.ts'
import { getScreentimeCategories, insertProductivity, upsertSyncState } from '../../db/index.ts'
import { lockActivityWatchSpans, reconcileActivityWatchSpans } from '../../services/activitywatch-spans.ts'
import { categorizeRecords, compileRules } from '../../services/screentime-categories.ts'
import { ensureAllCategoriesHaveTypes } from '../../services/screentime-category-sync.ts'

const recordsForEvents = (events: ActivityWatchEvent[], deviceName: string, isMobile: boolean) => {
  const unique = new Map<string, ProductivityRecord>()
  for (const event of events) {
    const start = new Date(event.timestamp)
    const duration = Math.round(event.duration)
    const key = JSON.stringify([+start, event.app])
    const prior = unique.get(key)
    if (
      prior &&
      (prior.duration_sec > duration || (prior.duration_sec === duration && !event.browser_segments))
    ) {
      continue
    }
    const context = event.browser_segments ?? prior?.browser_segments
    unique.set(key, {
      activity: event.app,
      browser_segments: context,
      device_name: deviceName,
      duration_sec: duration,
      end_time: new Date(+start + duration * 1000),
      is_mobile: isMobile,
      source: 'activitywatch',
      start_time: start,
      title: context && !event.browser_segments ? prior?.title : event.title || undefined,
    })
  }
  return [...unique.values()]
}

export const processActivityWatchEvents = async (
  user: string,
  events: ActivityWatchEvent[],
  deviceName: string,
  isMobile = false,
): Promise<ActivityWatchSyncResult> => {
  const records = recordsForEvents(events, deviceName, isMobile)
  return withUserTransaction(user, async (tx) => {
    await lockActivityWatchSpans(tx)
    const categories = await getScreentimeCategories(tx)
    if (categories.some((c) => !c.activity_type_name)) {
      await ensureAllCategoriesHaveTypes(user, categories, tx)
    }
    categorizeRecords(records, compileRules(categories))
    const changed = await insertProductivity(tx, records, true)
    if (records.length) {
      const bounds = records.reduce(
        (range, r) => ({
          start: r.start_time < range.start ? r.start_time : range.start,
          end: r.end_time > range.end ? r.end_time : range.end,
        }),
        { start: records[0].start_time, end: records[0].end_time },
      )
      await reconcileActivityWatchSpans(tx, categories, { device: deviceName, bounds })
    }
    await upsertSyncState(tx, {
      data_type: deviceName ? `productivity:${deviceName}` : 'productivity',
      last_sync_time: new Date(),
      provider: 'activitywatch',
      status: 'idle',
    })
    return { device_name: deviceName, records_stored: changed, status: 'success' }
  })
}
