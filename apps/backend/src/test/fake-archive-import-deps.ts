import { randomUUID } from 'node:crypto'

import type { ArchiveImportItemRecord, ArchiveImportRunRecord, ActivityTrackInput } from '../db/index.ts'
import type { Activity, Location, RawRecord, TimeSeriesPoint } from '../db/types.ts'
import type { ArchiveImportDeps } from '../services/archive-imports/types.ts'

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
   * times and tracks from `activities` and `tracks`.
   */
  states: Map<string, 'live' | 'deleted'>
  /** External ids whose insert hits a soft-deleted row, as `insertActivity` does without an id. */
  tombstones: Set<string>
  /** The activity types `activityTypeExists` knows. */
  knownTypes: Set<string>
  audits: { level: 'info' | 'warn' | 'error'; message: string }[]
  /** Row ids marked as having their detail. */
  detailSynced: string[]
  items: (runId: string) => ArchiveImportItemRecord[]
}

type StoredRun = Omit<ArchiveImportRunRecord, 'counts'>

/** An in-memory stand-in for the archive import tables and what the Strava and Garmin processing write. */
export const fakeArchiveImport = (): FakeArchiveImport => {
  const runs = new Map<string, StoredRun>()
  const items = new Map<string, Map<string, ArchiveImportItemRecord>>()
  const fake = {
    activities: [] as Activity[],
    audits: [] as FakeArchiveImport['audits'],
    detailSynced: [] as string[],
    knownTypes: new Set([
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
    rawRecords: [] as RawRecord[],
    states: new Map<string, 'live' | 'deleted'>(),
    timeSeries: [] as TimeSeriesPoint[],
    tombstones: new Set<string>(),
    tracks: [] as ActivityTrackInput[],
  }
  let clock = Date.parse('2026-11-29T12:00:00Z')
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

  const deps: ArchiveImportDeps = {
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
      findItemsInRange: async (_user, runId, field, min, max) =>
        [...itemsOf(runId).values()]
          .filter((item) => {
            const value = (item.data as Record<string, unknown> | null)?.[field]
            return typeof value === 'number' && value >= min && value <= max
          })
          .sort((a, b) => a.key.localeCompare(b.key)),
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
            return [
              [
                externalId,
                {
                  activity_id: activity?.id ?? externalId,
                  deleted: state === 'deleted',
                  end_time: activity?.end_time ?? null,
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
      findLiveActivityNear: async (_user, source, time, toleranceMs) =>
        fake.activities
          .filter((a) => a.source === source && live(a))
          .map((a) => ({ a, distance: Math.abs(a.start_time.getTime() - time.getTime()) }))
          .filter(({ distance }) => distance <= toleranceMs)
          .sort((x, y) => x.distance - y.distance)[0]?.a ?? null,
      findRawRecordExternalIds: async (_user, source, recordType, externalIds) =>
        new Set(
          externalIds.filter((id) =>
            fake.rawRecords.some(
              (r) => r.source === source && r.record_type === recordType && r.external_id === id,
            ),
          ),
        ),
      markActivityDetailSynced: async (_user, id) => {
        fake.detailSynced.push(id)
      },
      onTrackWritten: () => {},
      process: {
        activityTypeExists: async (_user, name) => fake.knownTypes.has(name),
        adoptLegacyActivity: async () => null,
        auditError: audit('error'),
        auditInfo: audit('info'),
        auditWarn: audit('warn'),
        deleteGarminActivityWithWrongType: async () => null,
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
        softDeleteSupersededLocations: async () => 0,
        upsertActivityTrack: async (_user, input) => {
          fake.tracks.push(input)
        },
      },
    },
    onActivityMutated: (user, type, start, end) => fake.mutated.push({ end, start, type, user }),
    strava: {
      auditInfo: async () => {},
      insertActivity: async (_user, activity) => {
        const externalId = activity.external_id!
        if (fake.tombstones.has(externalId)) return undefined as unknown as string
        const id = randomUUID()
        fake.activities.push({ ...activity, id })
        fake.states.set(externalId, 'live')
        return id
      },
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
  }

  return { ...fake, deps, items: (runId) => [...itemsOf(runId).values()] }
}
