import { randomUUID } from 'node:crypto'

import type { ArchiveImportItemRecord, ArchiveImportRunRecord, ActivityTrackInput } from '../db/index.ts'
import type { Activity, Location, RawRecord, TimeSeriesPoint } from '../db/types.ts'
import type { OuraDataType } from '../integrations/oura/process.ts'
import type { InFlightWork } from '../services/archive-imports/in-flight.ts'
import type { ArchiveImportDeps } from '../services/archive-imports/types.ts'

import { ouraWebhookDataTypeMap } from '../integrations/oura/webhook-api.ts'
import { gunzipCapped, readActivityFileInline } from '../services/activity-files/parse.ts'
import { definedOnly } from '../services/archive-imports/outcomes.ts'
import { createUserTurns } from '../services/archive-imports/user-turns.ts'
import { type Scrobble, storeScrobbles } from '../services/scrobbles.ts'

export interface FakeArchiveImport {
  deps: ArchiveImportDeps
  /** Every activity written, with its id; a Garmin write upserts by external id. */
  activities: Activity[]
  rawRecords: RawRecord[]
  timeSeries: TimeSeriesPoint[]
  locations: Location[]
  tracks: ActivityTrackInput[]
  mutated: { user: string; type: string; start: Date; end: Date }[]
  /**
   * Whether each external id is stored, live or deleted, by external id. The track states take the row's id,
   * times and tracks from `activities` and `tracks`, and its detail from `detailSynced` and `timeSeries`; a state
   * with no row in `activities` stands for an activity stored whole, its detail read.
   */
  states: Map<string, 'live' | 'deleted'>
  /** External ids whose insert hits a soft-deleted row, as `insertActivity` does without an id. */
  tombstones: Set<string>
  /** The activity types `activityTypeExists` knows. */
  knownTypes: Set<string>
  audits: { level: 'info' | 'warn' | 'error'; message: string }[]
  /** Row ids marked as having their detail. */
  detailSynced: string[]
  /** The calls to write cumulative points; they are also added to `timeSeries`. */
  cumulativeWrites: {
    source: string
    points: TimeSeriesPoint[]
    timezone: string
    options?: { replace_own_days?: string[] }
  }[]
  /** What `getUserTimezone` answers. */
  timezone: string
  /** The calls to the Oura sync's processing; each also stores the raw records it would. */
  ouraProcessed: { type: OuraDataType; data: unknown[] }[]
  /** Each call to store scrobbles; the scrobbles are also stored as `storeScrobbles` stores them. */
  scrobbleWrites: Scrobble[][]
  /** What the Oura import reads as the user's tag mappings. */
  tagMappings?: Record<string, string>
  items: (runId: string) => ArchiveImportItemRecord[]
}

type StoredRun = Omit<ArchiveImportRunRecord, 'counts'>

/** Runs every call's work and answers its outcome, joining nothing. */
export const inFlightAtOnce = <T>(): InFlightWork<T> => ({
  join: async (_key, start) => ({ done: true, value: await start() }),
})

/** An in-memory stand-in for the archive import tables and what the imports of each source write. */
export const fakeArchiveImport = (): FakeArchiveImport => {
  const runs = new Map<string, StoredRun>()
  const items = new Map<string, Map<string, ArchiveImportItemRecord>>()
  const fake = {
    activities: [] as Activity[],
    audits: [] as FakeArchiveImport['audits'],
    cumulativeWrites: [] as FakeArchiveImport['cumulativeWrites'],
    detailSynced: [] as string[],
    knownTypes: new Set([
      'fasting',
      'hiking',
      'other_workout',
      'running',
      'running_treadmill',
      'strength_training',
      'walking',
      'yoga',
    ]),
    locations: [] as Location[],
    mutated: [] as FakeArchiveImport['mutated'],
    ouraProcessed: [] as FakeArchiveImport['ouraProcessed'],
    rawRecords: [] as RawRecord[],
    scrobbleWrites: [] as Scrobble[][],
    states: new Map<string, 'live' | 'deleted'>(),
    timeSeries: [] as TimeSeriesPoint[],
    tombstones: new Set<string>(),
    tracks: [] as ActivityTrackInput[],
  }
  let clock = Date.parse('2026-11-29T12:00:00Z')
  let userTimezone = 'UTC'
  let tagMappings: Record<string, string> | undefined
  const now = () => new Date((clock += 1000))

  const itemsOf = (runId: string) => {
    if (!items.has(runId)) items.set(runId, new Map())
    return items.get(runId)!
  }
  const live = (activity: Activity) => fake.states.get(activity.external_id ?? '') !== 'deleted'
  const findLive = async (_user: string, source: string, externalId: string) =>
    fake.activities.find((a) => a.source === source && a.external_id === externalId && live(a)) ?? null
  const upsertActivity = async (_user: string, activity: Activity): Promise<string> => {
    const externalId = activity.external_id ?? ''
    if (fake.tombstones.has(externalId)) return undefined as unknown as string
    const existing = fake.activities.find((a) => a.source === activity.source && a.external_id === externalId)
    if (existing?.id) {
      Object.assign(existing, activity, { id: existing.id })
      return existing.id
    }
    const id = randomUUID()
    fake.activities.push({ ...activity, id })
    fake.states.set(externalId, 'live')
    return id
  }
  const insertNew = async (_user: string, activity: Activity): Promise<string> => {
    const externalId = activity.external_id ?? ''
    if (fake.tombstones.has(externalId)) return undefined as unknown as string
    const id = randomUUID()
    fake.activities.push({ ...activity, id })
    fake.states.set(externalId, 'live')
    return id
  }
  const insertNewLocations = async (_user: string, locations: Location[]) => {
    const fresh = locations.filter(
      (l) => !fake.locations.some((s) => s.source === l.source && s.time.getTime() === l.time.getTime()),
    )
    fake.locations.push(...fresh)
    return fresh.length
  }
  /**
   * As the database does: a point its source has at that time, or another source within a second with an equal
   * value, is left out.
   */
  const insertSkippingEqual = async (_db: unknown, points: TimeSeriesPoint[]) => {
    let written = 0
    for (const p of points) {
      const there = fake.timeSeries.some(
        (s) =>
          s.metric === p.metric &&
          (s.source === p.source
            ? s.time.getTime() === p.time.getTime()
            : Math.abs(s.time.getTime() - p.time.getTime()) <= 1000 &&
              Math.abs(s.value - p.value) <= Math.max(0.5, 0.005 * Math.abs(p.value))),
      )
      if (there) continue
      fake.timeSeries.push(p)
      written++
    }
    return { already: points.length - written, written }
  }
  const fixesOf = (source: string, start: Date, end: Date) =>
    fake.locations
      .filter((l) => l.source === source && l.time >= start && l.time <= end)
      .toSorted((a, b) => a.time.getTime() - b.time.getTime())
      .map((l) => ({ altitude: l.altitude ?? null, lat: l.lat, lon: l.lon, time: l.time }))
  const trackPointCount = (ewkt: string) => ewkt.split(',').length
  const equivalentTypes = (a: string, b: string) => {
    const generic = ['other_workout', 'exercise']
    return a === b || ((generic.includes(a) || generic.includes(b)) && a !== 'sleep' && b !== 'sleep')
  }
  const findEquivalent: ArchiveImportDeps['google']['findEquivalentActivity'] = async (
    _user,
    activity,
    toleranceMs = 60_000,
  ) => {
    const found = fake.activities.find(
      (a) =>
        fake.states.get(a.external_id ?? '') !== 'deleted' &&
        equivalentTypes(a.activity_type, activity.activity_type) &&
        Math.abs(a.start_time.getTime() - activity.start_time.getTime()) <= toleranceMs &&
        a.end_time !== undefined &&
        Math.abs(a.end_time.getTime() - activity.end_time.getTime()) <= toleranceMs,
    )
    return found?.id ? { id: found.id, source: found.source, start_time: found.start_time } : null
  }
  const upsertTrack = async (_user: string, input: ActivityTrackInput) => {
    const existing = fake.tracks.findIndex(
      (t) => t.activity_id === input.activity_id && t.source === input.source,
    )
    if (existing >= 0) fake.tracks[existing] = input
    else fake.tracks.push(input)
  }
  const writeCumulative: ArchiveImportDeps['google']['writeCumulativeImport'] = async (
    _user,
    source,
    points,
    timezone,
    options,
  ) => {
    fake.cumulativeWrites.push({ options, points, source, timezone })
    fake.timeSeries.push(...points)
    return { already: 0, written: points.length }
  }
  const findRawIds: ArchiveImportDeps['garmin']['findRawRecordExternalIds'] = async (
    _user,
    source,
    recordType,
    externalIds,
  ) =>
    new Set(
      externalIds.filter((id) =>
        fake.rawRecords.some(
          (r) => r.source === source && r.record_type === recordType && r.external_id === id,
        ),
      ),
    )
  const ouraRecordTypes = Object.fromEntries(
    Object.entries(ouraWebhookDataTypeMap).map(([recordType, dataType]) => [dataType, recordType]),
  ) as Record<OuraDataType, string>
  const audit =
    (level: FakeArchiveImport['audits'][number]['level']) =>
    async (_user: string, _category: string, message: string) => {
      fake.audits.push({ level, message })
    }

  const withCounts = (run: StoredRun): ArchiveImportRunRecord => {
    const counts = { duplicate: 0, failed: 0, imported: 0, indexed: 0, skipped: 0, updated: 0 }
    for (const item of itemsOf(run.id).values()) counts[item.outcome]++
    return { ...run, counts }
  }

  const findLiveNear: ArchiveImportDeps['garmin']['findLiveActivityNear'] = async (
    _user,
    source,
    time,
    toleranceMs,
  ) =>
    fake.activities
      .filter((a) => a.source === source && live(a))
      .map((a) => ({ a, distance: Math.abs(a.start_time.getTime() - time.getTime()) }))
      .filter(({ distance }) => distance <= toleranceMs)
      .sort((x, y) => x.distance - y.distance)[0]?.a ?? null
  const findLiveNearAll: ArchiveImportDeps['appleHealth']['findLiveActivitiesNear'] = async (
    _user,
    source,
    time,
    toleranceMs,
  ) =>
    fake.activities
      .filter((a) => a.source === source && live(a))
      .map((a) => ({ a, distance: Math.abs(a.start_time.getTime() - time.getTime()) }))
      .filter(({ distance }) => distance <= toleranceMs)
      .sort((x, y) => x.distance - y.distance)
      .map(({ a }) => a)
  const hasTrack: ArchiveImportDeps['activityFiles']['activityHasTrack'] = async (_user, ids) =>
    fake.tracks.some((t) => (Array.isArray(ids) ? ids : [ids]).includes(t.activity_id))

  const deps: ArchiveImportDeps = {
    activityFiles: {
      activityHasTrack: hasTrack,
      findEquivalentActivity: findEquivalent,
      insertActivity: insertNew,
      insertLocations: insertNewLocations,
      insertTimeSeriesSkippingEqual: insertSkippingEqual,
      onTrackWritten: () => {},
      softDeleteSupersededLocations: async () => 0,
      upsertActivityTrack: upsertTrack,
    },
    appleHealth: {
      activityHasTrack: hasTrack,
      findEquivalentActivity: findEquivalent,
      findLiveActivitiesNear: findLiveNearAll,
      getUserTimezone: async () => userTimezone,
      insertActivity: insertNew,
      insertLocations: insertNewLocations,
      insertTimeSeriesSkippingEqual: insertSkippingEqual,
      materializeSuperseded: async () => {},
      onTrackWritten: () => {},
      softDeleteActivitiesByExternalIds: async (_user, source, externalIds) => {
        const removed = fake.activities.filter(
          (a) => a.source === source && externalIds.includes(a.external_id ?? '') && live(a),
        )
        for (const a of removed) fake.states.set(a.external_id ?? '', 'deleted')
        return removed.length
      },
      softDeleteSupersededLocations: async () => 0,
      updateActivity: async (_user, id, updates) => {
        const activity = fake.activities.find((a) => a.id === id)
        if (!activity) return null
        Object.assign(activity, definedOnly({ ...updates }))
        return activity
      },
      upsertActivityTrack: upsertTrack,
      writeCumulativeImport: writeCumulative,
    },
    db: {
      createRun: async (_user, source) => {
        for (const run of runs.values()) {
          if (run.source === source && run.status === 'open') run.status = 'abandoned'
        }
        const time = now()
        const run: StoredRun = {
          completed_at: null,
          created_at: time,
          id: randomUUID(),
          source,
          status: 'open',
          updated_at: time,
          warnings: [],
        }
        runs.set(run.id, run)
        return withCounts(run)
      },
      findCompletedItems: async (_user, source, keys) =>
        keys.flatMap((key) => {
          const settled = [...runs.values()]
            .filter((run) => run.source === source && run.status === 'completed')
            .flatMap((run) => itemsOf(run.id).get(key) ?? [])
            .toSorted((a, b) => b.updated_at.getTime() - a.updated_at.getTime())
          return settled.slice(0, 1)
        }),
      findItemsInRange: async (_user, runId, min, max) =>
        [...itemsOf(runId).values()]
          .filter((item) => {
            const value = (item.data as Record<string, unknown> | null)?.start_ms
            return typeof value === 'number' && value >= min && value <= max
          })
          .sort((a, b) => a.key.localeCompare(b.key)),
      /** The rows of `activities` whose external id has a state; a state with no row has none. */
      findActivityRows: async (_user, source, externalIds) =>
        new Map(
          fake.activities.flatMap((a) =>
            a.id && a.source === source && externalIds.includes(a.external_id ?? '')
              ? [
                  [
                    a.external_id ?? '',
                    { deleted: !live(a), end_time: a.end_time ?? null, id: a.id, start_time: a.start_time },
                  ] as const,
                ]
              : [],
          ),
        ),
      findActivityStates: async (_user, _source, externalIds) =>
        new Map(
          externalIds.flatMap((id) => (fake.states.has(id) ? [[id, fake.states.get(id)!] as const] : [])),
        ),
      findActivityTrackStates: async (_user, source, externalIds) =>
        new Map(
          externalIds.flatMap((externalId) => {
            const state = fake.states.get(externalId)
            if (!state) return []
            const activity = fake.activities.find((a) => a.source === source && a.external_id === externalId)
            const tracks = fake.tracks.filter((t) => t.activity_id === activity?.id)
            const track =
              tracks.length === 0 ? 'none' : tracks.some((t) => t.full_resolution) ? 'full' : 'approximate'
            const detail =
              !activity?.id ||
              fake.detailSynced.includes(activity.id) ||
              fake.timeSeries.some(
                (p) =>
                  p.source === source &&
                  p.time >= activity.start_time &&
                  p.time <= (activity.end_time ?? activity.start_time),
              )
            return [
              [
                externalId,
                {
                  activity_id: activity?.id ?? externalId,
                  deleted: state === 'deleted',
                  detail,
                  end_time: activity?.end_time ?? null,
                  route_checked: activity?.data?.route_checked === true,
                  start_time: activity?.start_time ?? new Date(0),
                  track,
                },
              ] as const,
            ]
          }),
        ),
      getItem: async (_user, runId, key) => itemsOf(runId).get(key) ?? null,
      getItems: async (_user, runId, keys) => keys.flatMap((key) => itemsOf(runId).get(key) ?? []),
      getRun: async (_user, id) => {
        const run = runs.get(id)
        return run ? withCounts(run) : null
      },
      listIndexedItems: async (_user, runId, limit) =>
        [...itemsOf(runId).values()]
          .filter((item) => item.outcome === 'indexed')
          .sort((a, b) => a.key.localeCompare(b.key))
          .slice(0, limit),
      listItems: async (_user, runId, { limit, outcome }) =>
        [...itemsOf(runId).values()].filter((item) => !outcome || item.outcome === outcome).slice(0, limit),
      mergeIndexItemData: async (_user, runId, indexItems) => {
        for (const { data, key } of indexItems) {
          const existing = itemsOf(runId).get(key)
          itemsOf(runId).set(key, {
            activity_id: existing?.activity_id ?? null,
            data: { ...(existing?.data as Record<string, unknown> | null), ...data },
            key,
            message: existing?.message ?? null,
            outcome: existing?.outcome ?? 'indexed',
            run_id: runId,
            updated_at: now(),
          })
        }
      },
      markActivityDetailSynced: async (_user, id) => {
        fake.detailSynced.push(id)
      },
      mergeActivityData: async (_user, id, patch) => {
        const activity = fake.activities.find((a) => a.id === id)
        if (activity) activity.data = { ...activity.data, ...patch }
      },
      listRuns: async (_user, { limit, source }) =>
        [...runs.values()]
          .filter((run) => !source || run.source === source)
          .toReversed()
          .slice(0, limit)
          .map(withCounts),
      setItemOutcomes: async (_user, runId, outcomes) => {
        for (const { activity_id, key, message, outcome } of outcomes) {
          const existing = itemsOf(runId).get(key)
          itemsOf(runId).set(key, {
            activity_id: activity_id ?? null,
            data: existing?.data ?? null,
            key,
            message: message ?? null,
            outcome,
            run_id: runId,
            updated_at: now(),
          })
        }
      },
      updateRun: async (_user, id, { status, warnings }) => {
        const run = runs.get(id)!
        if (status) run.status = status
        if (status === 'completed') run.completed_at = now()
        if (warnings) run.warnings = warnings
        run.updated_at = now()
      },
      upsertIndexItems: async (_user, runId, indexItems) => {
        for (const { data, key } of indexItems) {
          const existing = itemsOf(runId).get(key)
          if (existing && existing.outcome !== 'indexed') continue
          itemsOf(runId).set(key, {
            activity_id: null,
            data,
            key,
            message: null,
            outcome: 'indexed',
            run_id: runId,
            updated_at: now(),
          })
        }
      },
    },
    garmin: {
      findActivityByExternalId: findLive,
      findLiveActivityNear: findLiveNear,
      findRawRecordDataInRange: async (_user, source, recordType, start, end) =>
        fake.rawRecords
          .filter(
            (r) =>
              r.source === source &&
              r.record_type === recordType &&
              r.recorded_at >= start &&
              r.recorded_at < end,
          )
          .map((r) => r.data),
      findRawRecordExternalIds: findRawIds,
      getUserTimezone: async () => userTimezone,
      insertTimeSeriesCounted: async (_db, points) => {
        let written = 0
        for (const p of points) {
          const at = fake.timeSeries.findIndex(
            (s) => s.metric === p.metric && s.source === p.source && s.time.getTime() === p.time.getTime(),
          )
          if (at >= 0 && fake.timeSeries[at].value === p.value) continue
          if (at >= 0) fake.timeSeries[at] = p
          else fake.timeSeries.push(p)
          written++
        }
        return { already: points.length - written, written }
      },
      markActivityDetailSynced: async (_user, id) => {
        fake.detailSynced.push(id)
      },
      onTrackWritten: () => {},
      process: {
        activityTypeExists: async (_user, name) => fake.knownTypes.has(name),
        addMeal: async () => ({ success: true }),
        adoptLegacyActivity: async () => null,
        auditError: audit('error'),
        auditInfo: audit('info'),
        auditWarn: audit('warn'),
        deleteGarminActivityWithWrongType: async () => null,
        deleteMeal: async () => ({ success: true }),
        getUserTimezone: async () => 'UTC',
        findActivityByExternalId: findLive,
        insertActivity: upsertActivity,
        insertLocations: async (_user, locations) => {
          fake.locations.push(...locations)
          return locations.length
        },
        insertRawRecord: async (_user, record) => {
          fake.rawRecords.push(record)
        },
        insertTimeSeries: async (_user, points) => {
          fake.timeSeries.push(...points)
        },
        landCatalogActivityType: async (_user, name) => (fake.knownTypes.has(name) ? name : null),
        softDeleteSupersededLocations: async () => 0,
        storeGarminHrZones: async () => {},
        upsertActivityTrack: async (_user, input) => {
          fake.tracks.push(input)
        },
        writeDailyTotals: async (_user, totals) => {
          fake.timeSeries.push(...totals.map(({ date: _date, ...point }) => point))
        },
      },
    },
    google: {
      findEquivalentActivity: findEquivalent,
      findActivitiesMissingTrackPoints: async (_user, source, range, { limit, types }) =>
        fake.activities
          .flatMap((a) => {
            if (a.source !== source || !live(a) || !a.id || !a.end_time) return []
            const overlaps = a.start_time <= range.end && a.end_time >= range.start
            if (!overlaps || !types.includes(a.activity_type)) return []
            const fixes = fixesOf(source, a.start_time, a.end_time).length
            const own = fake.tracks.find((t) => t.activity_id === a.id && t.source === source)
            const otherFull = fake.tracks.some(
              (t) => t.activity_id === a.id && t.source !== source && t.full_resolution,
            )
            if (fixes < 2 || fixes <= (own ? trackPointCount(own.ewkt) : 0) || otherFull) return []
            return [{ end_time: a.end_time, id: a.id, start_time: a.start_time }]
          })
          .toSorted((a, b) => a.start_time.getTime() - b.start_time.getTime())
          .slice(0, limit),
      getUserTimezone: async () => userTimezone,
      insertActivity: insertNew,
      insertLocations: insertNewLocations,
      insertTimeSeriesSkippingEqual: insertSkippingEqual,
      onTrackWritten: () => {},
      rebuildActivityTrack: async (_user, { activity_id, end, source, start }, build) => {
        const ewkt = build(fixesOf(source, start, end))
        if (!ewkt) return false
        const track = { activity_id, ewkt, full_resolution: true, source }
        const existing = fake.tracks.findIndex((t) => t.activity_id === activity_id && t.source === source)
        if (existing >= 0) fake.tracks[existing] = track
        else fake.tracks.push(track)
        return true
      },
      writeCumulativeImport: writeCumulative,
    },
    gunzip: gunzipCapped,
    inFlight: inFlightAtOnce(),
    inUserTurn: createUserTurns(),
    lastfm: {
      findRawRecordExternalIds: findRawIds,
      storeScrobbles: async (user, scrobbles) => {
        fake.scrobbleWrites.push(scrobbles)
        return storeScrobbles(
          {
            insertActivities: async (_user, activities) => fake.activities.push(...activities),
            mergeRawRecords: async (_user, records) => {
              fake.rawRecords.push(...records)
            },
          },
          user,
          scrobbles,
        )
      },
    },
    onActivityMutated: (user, type, start, end) => fake.mutated.push({ end, start, type, user }),
    oura: {
      findRawRecordExternalIds: findRawIds,
      getTagMappings: async () => tagMappings,
      getUserTimezone: async () => userTimezone,
      process: async (_user, type, data) => {
        fake.ouraProcessed.push({ data, type })
        if (type === 'heartRate') return
        for (const record of data as Record<string, unknown>[]) {
          fake.rawRecords.push({
            data: record,
            external_id: String(record.external_id ?? record.id),
            record_type: ouraRecordTypes[type],
            recorded_at: new Date(0),
            source: 'oura',
          })
        }
      },
    },
    parseActivityFile: readActivityFileInline,
    polar: {
      findEquivalentActivity: findEquivalent,
      getUserTimezone: async () => userTimezone,
      insertActivity: insertNew,
      insertLocations: insertNewLocations,
      insertTimeSeriesSkippingEqual: insertSkippingEqual,
      onTrackWritten: () => {},
      softDeleteSupersededLocations: async () => 0,
      upsertActivityTrack: upsertTrack,
      writeCumulativeImport: writeCumulative,
    },
    strava: {
      auditInfo: async () => {},
      insertActivity: insertNew,
      insertLocations: async (_user, locations) => {
        fake.locations.push(...locations)
        return locations.length
      },
      insertRawRecord: async (_user, record) => {
        fake.rawRecords.push(record)
      },
      insertTimeSeries: async (_user, points) => {
        fake.timeSeries.push(...points)
      },
      onTrackWritten: () => {},
      resolveOrCreateActivityType: async (_user, name) => name,
      softDeleteSupersededLocations: async () => 0,
      upsertActivityTrack: async (_user, input) => {
        fake.tracks.push(input)
      },
    },
    withings: {
      findEquivalentActivity: findEquivalent,
      getUserTimezone: async () => userTimezone,
      insertActivity: insertNew,
      insertTimeSeriesSkippingEqual: insertSkippingEqual,
      writeCumulativeImport: writeCumulative,
    },
    zero: {
      findEquivalentActivity: findEquivalent,
      insertActivity: insertNew,
      landCatalogActivityType: async (_user, name) => (fake.knownTypes.has(name) ? name : null),
    },
  }

  return {
    ...fake,
    deps,
    items: (runId) => [...itemsOf(runId).values()],
    get timezone() {
      return userTimezone
    },
    set timezone(value) {
      userTimezone = value
    },
    get tagMappings() {
      return tagMappings
    },
    set tagMappings(value) {
      tagMappings = value
    },
  }
}
