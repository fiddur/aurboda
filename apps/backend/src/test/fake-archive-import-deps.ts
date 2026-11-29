import { randomUUID } from 'node:crypto'

import type { ArchiveImportItemRecord, ArchiveImportRunRecord, ActivityTrackInput } from '../db/index.ts'
import type { Activity, Location, RawRecord, TimeSeriesPoint } from '../db/types.ts'
import type { ArchiveImportDeps } from '../services/archive-imports/types.ts'

export interface FakeArchiveImport {
  deps: ArchiveImportDeps
  activities: Activity[]
  rawRecords: RawRecord[]
  timeSeries: TimeSeriesPoint[]
  locations: Location[]
  tracks: ActivityTrackInput[]
  mutated: { user: string; type: string; start: Date; end: Date }[]
  /** What `findActivityStatesByExternalIds` answers, by external id. */
  states: Map<string, 'live' | 'deleted'>
  /** External ids whose insert hits a soft-deleted row, as `insertActivity` does without an id. */
  tombstones: Set<string>
  items: (runId: string) => ArchiveImportItemRecord[]
}

type StoredRun = Omit<ArchiveImportRunRecord, 'counts'>

/** An in-memory stand-in for the archive import tables and what the Strava processing writes. */
export const fakeArchiveImport = (): FakeArchiveImport => {
  const runs = new Map<string, StoredRun>()
  const items = new Map<string, Map<string, ArchiveImportItemRecord>>()
  const fake = {
    activities: [] as Activity[],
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
  const withCounts = (run: StoredRun): ArchiveImportRunRecord => {
    const counts = { duplicate: 0, failed: 0, imported: 0, indexed: 0, skipped: 0 }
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
      findActivityStates: async (_user, _source, externalIds) =>
        new Map(
          externalIds.flatMap((id) => (fake.states.has(id) ? [[id, fake.states.get(id)!] as const] : [])),
        ),
      getItem: async (_user, runId, key) => itemsOf(runId).get(key) ?? null,
      getItems: async (_user, runId, keys) => keys.flatMap((key) => itemsOf(runId).get(key) ?? []),
      getRun: async (_user, id) => {
        const run = runs.get(id)
        return run ? withCounts(run) : null
      },
      listIndexedItems: async (_user, runId) =>
        [...itemsOf(runId).values()].filter((item) => item.outcome === 'indexed'),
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
