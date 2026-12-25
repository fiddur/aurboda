import type { ActivityWatchEvent, ActivityWatchSyncResult } from '@aurboda/api-spec'

import type { ProductivityRecord } from '../../db/types.ts'
import type { SpanWindow } from '../../services/activitywatch-spans.ts'
import type { ActivityNotifier } from '../../services/deduction-queue.ts'

import { withUserTransaction } from '../../db/connection.ts'
import {
  getScreentimeCategories,
  getSegmentedProductivityIds,
  insertProductivity,
  supersedeClippedProductivity,
  type UploadedInterval,
  upsertSyncState,
} from '../../db/index.ts'
import { lockActivityWatchSpans, reconcileActivityWatchSpans } from '../../services/activitywatch-spans.ts'
import { adoptLegacyActivityWatchSpans } from '../../services/adopt-legacy-activitywatch-spans.ts'
import { syncProductivitySegments } from '../../services/productivity-segments.ts'
import { categorizeRecords } from '../../services/screentime-categories.ts'
import { ensureAllCategoriesHaveTypes } from '../../services/screentime-category-sync.ts'
import { categoryResolver } from '../../services/screentime-rules.ts'

const ACTIVITY_MAX_CHARS = 255

const withoutNul = (text: string) => text.replaceAll('\u0000', '')

// Postgres rejects NUL in text and an over-long `productivity.activity`; such a batch would fail on
// every retry and stall the device, so it is stored sanitised instead. Counted in code points, as
// VARCHAR counts characters.
const activityName = (app: string) => [...withoutNul(app)].slice(0, ACTIVITY_MAX_CHARS).join('')

const storedTitle = (title?: string) => (title && withoutNul(title)) || undefined

const replayBrowserDetails = (
  incoming: ActivityWatchEvent['browser_segments'],
  title: string | undefined,
  prior?: ProductivityRecord,
) => {
  const saved = prior?.browser_segments
  if (incoming?.length === 0 || saved?.length === 0) {
    return { browser_segments: [], title: undefined }
  }
  return {
    browser_segments: incoming ?? saved,
    title: saved && !incoming ? prior?.title : title,
  }
}

// One INSERT ... ON CONFLICT cannot touch a row twice, so events that share the conflict key
// (start to the millisecond, app) are folded into one record; the longest is the latest heartbeat.
// Each event keeps its own interval, with the unrounded end: an event that starts a moment after a
// rounded-up end must not look nested.
const recordsAndIntervals = (events: ActivityWatchEvent[], deviceName: string, isMobile: boolean) => {
  const unique = new Map<string, ProductivityRecord>()
  const intervals: UploadedInterval[] = []
  for (const event of events) {
    const app = activityName(event.app)
    if (!app) continue
    const start = new Date(event.timestamp)
    const title = storedTitle(event.title)
    intervals.push({
      activity: app,
      has_tab_details: event.browser_segments !== undefined,
      end: new Date(Math.trunc(+start + event.duration * 1000)),
      start,
      title,
    })
    const incomingDuration = Math.round(event.duration)
    const key = JSON.stringify([+start, app])
    const prior = unique.get(key)
    const clearsDetails = event.browser_segments?.length === 0
    if (
      prior &&
      !clearsDetails &&
      (prior.duration_sec > incomingDuration ||
        (prior.duration_sec === incomingDuration && !event.browser_segments))
    ) {
      continue
    }
    const duration = Math.max(incomingDuration, prior?.duration_sec ?? incomingDuration)
    unique.set(key, {
      activity: app,
      ...replayBrowserDetails(event.browser_segments, title, prior),
      device_name: deviceName,
      duration_sec: duration,
      end_time: new Date(+start + duration * 1000),
      is_mobile: isMobile,
      source: 'activitywatch',
      start_time: start,
    })
  }
  return { intervals, records: [...unique.values()] }
}

export const processActivityWatchEvents = async (
  user: string,
  events: ActivityWatchEvent[],
  deviceName: string,
  isMobile = false,
  // The caller notifies over `changed`; a background adoption outlives the call.
  notifyAdoption?: ActivityNotifier,
): Promise<ActivityWatchSyncResult & { changed?: SpanWindow }> => {
  const { intervals, records } = recordsAndIntervals(events, deviceName, isMobile)
  const { legacyPending, resolver, result, spansChanged } = await withUserTransaction(user, async (tx) => {
    await lockActivityWatchSpans(tx)
    const categories = await getScreentimeCategories(tx)
    if (categories.some((c) => !c.activity_type_name)) {
      await ensureAllCategoriesHaveTypes(user, categories, tx)
    }
    const categoryRules = categoryResolver(user, categories)
    await categorizeRecords(records, categoryRules)
    const changed = await insertProductivity(tx, records, {
      preserveHeartbeats: true,
      ruleTimedOut: categoryRules.timedOut(),
    })
    const superseded = await supersedeClippedProductivity(tx, deviceName, intervals)
    const segmented = await getSegmentedProductivityIds(
      tx,
      deviceName,
      records.map((r) => r.start_time),
    )
    const segmentsChanged = await syncProductivitySegments(tx, segmented, categoryRules)
    const bounds =
      changed || superseded || segmentsChanged.length > 0
        ? records.reduce(
            (range, r) => ({
              start: r.start_time < range.start ? r.start_time : range.start,
              end: r.end_time > range.end ? r.end_time : range.end,
            }),
            { start: records[0].start_time, end: records[0].end_time },
          )
        : undefined
    const spans = await reconcileActivityWatchSpans(tx, categories, { device: deviceName, bounds })
    await upsertSyncState(tx, {
      data_type: deviceName ? `productivity:${deviceName}` : 'productivity',
      last_sync_time: new Date(),
      provider: 'activitywatch',
      status: 'idle',
    })
    const acknowledgement: ActivityWatchSyncResult = {
      device_name: deviceName,
      records_stored: changed,
      status: 'success',
    }
    return {
      legacyPending: spans.legacy_pending,
      resolver: categoryRules,
      result: acknowledgement,
      spansChanged: spans.changed,
    }
  })
  await resolver.reportFailures()
  if (legacyPending) void adoptLegacyActivityWatchSpans(user, notifyAdoption)
  return { ...result, changed: spansChanged }
}
