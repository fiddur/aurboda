import { describe, expect, it, vi } from 'vitest'

import type { SyncState } from '../../db/types.ts'
import type { GravlClient } from './client.ts'
import type { GravlWorkoutDetail, GravlWorkoutSummary } from './types.ts'

vi.mock('../../db/index.ts', () => ({
  adoptLegacyActivity: vi.fn(),
  findActivityByExternalId: vi.fn(),
  findDeletedActivityByExternalId: vi.fn(),
  getAllSyncStates: vi.fn(),
  getSyncState: vi.fn(),
  insertActivity: vi.fn(),
  insertRawRecord: vi.fn(),
  materializeSuperseded: vi.fn(),
  restoreEmptyImportTombstone: vi.fn(),
  restoreSetlessTombstone: vi.fn(),
  softDeleteActivityByExternalId: vi.fn(),
  upsertSyncState: vi.fn(),
}))
vi.mock('../../db/notes.ts', () => ({ upsertSyncedNote: vi.fn() }))
vi.mock('../../services/audit-log.ts', () => ({ auditError: vi.fn(), auditInfo: vi.fn() }))
vi.mock('../../services/settings.ts', () => ({ getSettings: vi.fn() }))

import { GravlApiError } from './client.ts'
import {
  calculateRetryAfter,
  enrichGravlWorkout,
  type GravlSyncDeps,
  isRateLimited,
  syncGravlWorkouts,
} from './sync.ts'

const NOW = new Date('2026-09-03T10:00:00Z')

const summary = (id: string, type: GravlWorkoutSummary['type'] = 'today'): GravlWorkoutSummary => ({
  calories: 0,
  durationMinutes: 30,
  endDate: '2026-09-02T06:30:00Z',
  exerciseCount: 1,
  id,
  name: `Workout ${id}`,
  notes: null,
  personalRecordCount: 0,
  startDate: '2026-09-02T06:00:00Z',
  type,
  volume: 0,
})

const detailOf = (id: string): GravlWorkoutDetail => ({ ...summary(id), exercises: [] })

const page = (items: GravlWorkoutSummary[], hasNextPage = false) => ({
  hasNextPage,
  hasPreviousPage: false,
  items,
  pageNumber: 1,
  totalCount: items.length,
  totalPages: 1,
})

/** Every chunk lists `items` on page 1 and nothing after, as Gravl does when it ignores `StartDate`. */
const listing = (items: GravlWorkoutSummary[]) =>
  vi.fn(async (_token: string, params: { page?: number }) => page(params.page === 1 ? items : []))

const makeClient = (overrides: Partial<GravlClient> = {}): GravlClient =>
  ({
    getAccessToken: vi.fn().mockResolvedValue('gat'),
    getWorkout: vi.fn(async (_token: string, id: string) => detailOf(id)),
    listWorkouts: listing([
      summary('a'),
      summary('ext', 'external'),
      { ...summary('empty'), exerciseCount: 0 },
      summary('b'),
    ]),
    ...overrides,
  }) as unknown as GravlClient

const makeDeps = (
  state: SyncState | null,
  outcomes: Record<string, 'enriched' | 'updated' | 'created' | 'removed' | 'skipped'> = {},
) => {
  const deps: GravlSyncDeps = {
    auditError: vi.fn(),
    auditInfo: vi.fn(),
    findDeletedActivityByExternalId: vi.fn().mockResolvedValue(null),
    getSyncState: vi.fn().mockResolvedValue(state),
    now: () => NOW,
    processWorkout: vi.fn(async (_user, detail) => outcomes[detail.id] ?? 'created'),
    removeExternalWorkout: vi.fn().mockResolvedValue('removed'),
    retractEmptyImport: vi.fn().mockResolvedValue('removed'),
    upsertSyncState: vi.fn(),
  }
  return deps
}

describe('syncGravlWorkouts', () => {
  it('lists the first-sync window, removes external copies and empty imports, fetches detail and counts outcomes', async () => {
    const client = makeClient()
    const deps = makeDeps(null, { a: 'enriched', b: 'created' })

    const result = await syncGravlWorkouts('alice', client, {}, deps)

    expect(result).toEqual({
      activities_created: 1,
      activities_enriched: 1,
      status: 'success',
      workouts_processed: 2,
    })
    expect(client.listWorkouts).toHaveBeenCalledWith('gat', {
      endDate: new Date('2026-07-05T10:00:00Z'),
      page: 1,
      startDate: new Date('2026-06-05T10:00:00Z'),
    })
    expect(client.getWorkout).toHaveBeenCalledTimes(2)
    expect(deps.removeExternalWorkout).toHaveBeenCalledTimes(1)
    expect(deps.retractEmptyImport).toHaveBeenCalledTimes(1)
    expect(client.getWorkout).not.toHaveBeenCalledWith('gat', 'ext')
    expect(deps.removeExternalWorkout).toHaveBeenCalledWith('alice', 'ext')
    expect(client.getWorkout).not.toHaveBeenCalledWith('gat', 'empty')
    expect(deps.retractEmptyImport).toHaveBeenCalledWith('alice', 'empty')
    expect(deps.upsertSyncState).toHaveBeenLastCalledWith('alice', {
      data_type: 'workouts',
      error_message: undefined,
      last_sync_time: NOW,
      provider: 'gravl',
      retry_after: undefined,
      status: 'idle',
    })
  })

  it('fetches detail for an external workout that may carry logged sets, and removes the rest unfetched', async () => {
    const client = makeClient({
      listWorkouts: listing([
        { ...summary('ext-many', 'external'), exerciseCount: 2 },
        { ...summary('ext-volume', 'external'), exerciseCount: 1, volume: 5370 },
        { ...summary('ext-plain', 'external'), exerciseCount: 1, volume: 0 },
      ]),
    })
    const deps = makeDeps(null)

    await syncGravlWorkouts('alice', client, {}, deps)

    expect(client.getWorkout).toHaveBeenCalledTimes(2)
    expect(client.getWorkout).toHaveBeenCalledWith('gat', 'ext-many')
    expect(client.getWorkout).toHaveBeenCalledWith('gat', 'ext-volume')
    expect(client.getWorkout).not.toHaveBeenCalledWith('gat', 'ext-plain')
    expect(deps.processWorkout).toHaveBeenCalledWith('alice', expect.objectContaining({ id: 'ext-many' }))
    expect(deps.processWorkout).toHaveBeenCalledWith('alice', expect.objectContaining({ id: 'ext-volume' }))
    expect(deps.removeExternalWorkout).toHaveBeenCalledTimes(1)
    expect(deps.removeExternalWorkout).toHaveBeenCalledWith('alice', 'ext-plain')
    expect(deps.retractEmptyImport).not.toHaveBeenCalled()
  })

  it('re-covers two days before the last sync on an incremental run and follows pagination', async () => {
    const client = makeClient({
      listWorkouts: vi
        .fn()
        .mockResolvedValueOnce(page([summary('a')], true))
        .mockResolvedValueOnce(page([summary('b')], false))
        .mockResolvedValueOnce(page([])),
    })
    const deps = makeDeps({
      data_type: 'workouts',
      last_sync_time: new Date('2026-09-01T10:00:00Z'),
      provider: 'gravl',
      status: 'idle',
    })

    const result = await syncGravlWorkouts('alice', client, {}, deps)

    expect(result.workouts_processed).toBe(2)
    expect(client.listWorkouts).toHaveBeenNthCalledWith(1, 'gat', {
      endDate: NOW,
      page: 1,
      startDate: new Date('2026-08-30T10:00:00Z'),
    })
    expect(client.listWorkouts).toHaveBeenNthCalledWith(2, 'gat', expect.objectContaining({ page: 2 }))
  })

  it('lists a long window in 30-day chunks, oldest first, each paged until an empty page', async () => {
    const client = makeClient({
      listWorkouts: vi
        .fn()
        .mockResolvedValueOnce(page([summary('a')]))
        .mockResolvedValueOnce(page([]))
        .mockResolvedValueOnce(page([summary('b')]))
        .mockResolvedValueOnce(page([]))
        .mockResolvedValueOnce(page([summary('c')]))
        .mockResolvedValueOnce(page([])),
    })
    const deps = makeDeps(null)

    const result = await syncGravlWorkouts('alice', client, {}, deps)

    expect(result.workouts_processed).toBe(3)
    expect(vi.mocked(client.listWorkouts).mock.calls.map(([, params]) => params)).toEqual([
      { endDate: new Date('2026-07-05T10:00:00Z'), page: 1, startDate: new Date('2026-06-05T10:00:00Z') },
      { endDate: new Date('2026-07-05T10:00:00Z'), page: 2, startDate: new Date('2026-06-05T10:00:00Z') },
      { endDate: new Date('2026-08-04T10:00:00Z'), page: 1, startDate: new Date('2026-07-05T10:00:00Z') },
      { endDate: new Date('2026-08-04T10:00:00Z'), page: 2, startDate: new Date('2026-07-05T10:00:00Z') },
      { endDate: NOW, page: 1, startDate: new Date('2026-08-04T10:00:00Z') },
      { endDate: NOW, page: 2, startDate: new Date('2026-08-04T10:00:00Z') },
    ])
  })

  it('keeps paging past hasNextPage: false until a page comes back empty', async () => {
    const client = makeClient({
      listWorkouts: vi
        .fn()
        .mockResolvedValueOnce(page([summary('a')], false))
        .mockResolvedValueOnce(page([summary('b')], false))
        .mockResolvedValueOnce(page([], true)),
    })
    const deps = makeDeps({
      data_type: 'workouts',
      last_sync_time: new Date('2026-09-01T10:00:00Z'),
      provider: 'gravl',
      status: 'idle',
    })

    const result = await syncGravlWorkouts('alice', client, {}, deps)

    expect(result.workouts_processed).toBe(2)
    expect(client.listWorkouts).toHaveBeenCalledTimes(3)
    expect(client.listWorkouts).toHaveBeenLastCalledWith('gat', expect.objectContaining({ page: 3 }))
  })

  it('handles a workout listed in more than one chunk once', async () => {
    const client = makeClient({
      listWorkouts: listing([
        summary('a'),
        summary('ext', 'external'),
        { ...summary('empty'), exerciseCount: 0 },
      ]),
    })
    const deps = makeDeps(null)

    const result = await syncGravlWorkouts('alice', client, {}, deps)

    expect(client.listWorkouts).toHaveBeenCalledTimes(6)
    expect(client.getWorkout).toHaveBeenCalledTimes(1)
    expect(deps.processWorkout).toHaveBeenCalledTimes(1)
    expect(deps.removeExternalWorkout).toHaveBeenCalledTimes(1)
    expect(deps.retractEmptyImport).toHaveBeenCalledTimes(1)
    expect(result.workouts_processed).toBe(1)
  })

  it('still requests the next page when the first page of a chunk only repeats an earlier chunk', async () => {
    const client = makeClient({
      listWorkouts: vi.fn(async (_token: string, params: { page?: number; startDate?: Date }) => {
        const secondChunk = params.startDate!.getTime() > new Date('2026-06-10T00:00:00Z').getTime()
        if (!secondChunk) return page(params.page === 1 ? [summary('a'), summary('b')] : [])
        if (params.page === 1) return page([summary('a'), summary('b')])
        if (params.page === 2) return page([summary('c')])
        return page([])
      }),
    })
    const deps = makeDeps(null)

    const result = await syncGravlWorkouts('alice', client, {}, deps)

    expect(result.workouts_processed).toBe(3)
    expect(client.getWorkout).toHaveBeenCalledTimes(3)
  })

  it('stops paging a chunk when a page repeats the previous one', async () => {
    const client = makeClient({
      listWorkouts: vi.fn().mockResolvedValue(page([summary('a'), summary('b')], true)),
    })
    const deps = makeDeps({
      data_type: 'workouts',
      last_sync_time: new Date('2026-09-01T10:00:00Z'),
      provider: 'gravl',
      status: 'idle',
    })

    const result = await syncGravlWorkouts('alice', client, {}, deps)

    expect(result.workouts_processed).toBe(2)
    expect(client.listWorkouts).toHaveBeenCalledTimes(2)
  })

  it('honours an explicit full resync start date', async () => {
    const client = makeClient()
    const deps = makeDeps({ data_type: 'workouts', last_sync_time: NOW, provider: 'gravl', status: 'idle' })
    await syncGravlWorkouts(
      'alice',
      client,
      { fullResync: true, startDate: new Date('2025-01-01T00:00:00Z') },
      deps,
    )
    expect(client.listWorkouts).toHaveBeenCalledWith(
      'gat',
      expect.objectContaining({ startDate: new Date('2025-01-01T00:00:00Z') }),
    )
  })

  it('skips while a rate-limit hold is in force', async () => {
    const client = makeClient()
    const retryAfter = new Date(NOW.getTime() + 600_000)
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const deps = makeDeps({
      data_type: 'workouts',
      provider: 'gravl',
      retry_after: retryAfter,
      status: 'rate_limited',
    })
    const result = await syncGravlWorkouts('alice', client, {}, deps)
    vi.useRealTimers()
    expect(result).toMatchObject({ status: 'skipped', retry_after: retryAfter.toISOString() })
    expect(client.listWorkouts).not.toHaveBeenCalled()
  })

  it('records the Retry-After on a 429 and does not advance last_sync_time', async () => {
    const client = makeClient({
      getWorkout: vi.fn().mockRejectedValue(new GravlApiError('Gravl API 429', 429, 120)),
    })
    const deps = makeDeps(null)

    const result = await syncGravlWorkouts('alice', client, {}, deps)

    expect(result.status).toBe('rate_limited')
    expect(result.retry_after).toBe('2026-09-03T10:02:00.000Z')
    const last = vi.mocked(deps.upsertSyncState).mock.calls.at(-1)![1]
    expect(last).toMatchObject({ retry_after: new Date('2026-09-03T10:02:00Z'), status: 'rate_limited' })
    expect(last.last_sync_time).toBeUndefined()
  })

  it('marks an auth failure as an error naming the token', async () => {
    const client = makeClient({
      getWorkout: vi.fn().mockRejectedValue(new GravlApiError('Gravl API 401', 401)),
    })
    const deps = makeDeps(null)
    const result = await syncGravlWorkouts('alice', client, {}, deps)
    expect(result.status).toBe('error')
    expect(vi.mocked(deps.upsertSyncState).mock.calls.at(-1)![1]).toMatchObject({
      auth_failed_at: NOW,
      error_message: 'Gravl rejected the token: Gravl API 401',
      status: 'error',
    })
    expect(deps.auditError).toHaveBeenCalled()
  })

  it('records no auth failure on another error', async () => {
    const client = makeClient({
      getWorkout: vi.fn().mockRejectedValue(new GravlApiError('Gravl API 500', 500)),
    })
    const deps = makeDeps(null)
    await syncGravlWorkouts('alice', client, {}, deps)
    expect(vi.mocked(deps.upsertSyncState).mock.calls.at(-1)![1].auth_failed_at).toBeUndefined()
  })

  it('reports a not-connected user as an error rather than throwing', async () => {
    const client = makeClient({
      getAccessToken: vi.fn().mockRejectedValue(new Error('Gravl is not connected')),
    })
    const deps = makeDeps(null)
    const result = await syncGravlWorkouts('alice', client, {}, deps)
    expect(result).toMatchObject({ error: 'Gravl is not connected', status: 'error' })
  })
})

describe('enrichGravlWorkout', () => {
  const enrichDeps = (state: SyncState | null, processWorkout = vi.fn().mockResolvedValue('enriched')) => ({
    auditInfo: vi.fn(),
    findDeletedActivityByExternalId: vi.fn().mockResolvedValue(null),
    getSyncState: vi.fn().mockResolvedValue(state),
    processWorkout,
  })

  it('fetches one workout and processes it', async () => {
    const client = makeClient()
    const deps = enrichDeps(null)
    expect(await enrichGravlWorkout('alice', client, 'a', deps)).toBe('enriched')
    expect(client.getWorkout).toHaveBeenCalledWith('gat', 'a')
    expect(deps.processWorkout).toHaveBeenCalledWith('alice', expect.objectContaining({ id: 'a' }))
  })

  it('reports a removed external round-trip', async () => {
    const client = makeClient()
    const deps = enrichDeps(null, vi.fn().mockResolvedValue('removed'))
    expect(await enrichGravlWorkout('alice', client, 'a', deps)).toBe('removed')
  })

  it('propagates API failures so the queue can retry', async () => {
    const client = makeClient({
      getWorkout: vi.fn().mockRejectedValue(new GravlApiError('Gravl API 404', 404)),
    })
    await expect(enrichGravlWorkout('alice', client, 'a', enrichDeps(null))).rejects.toThrow(/404/)
  })

  it('skips while a rate-limit hold is in force instead of hitting Gravl again', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const client = makeClient()
    const deps = enrichDeps({
      data_type: 'workouts',
      provider: 'gravl',
      retry_after: new Date(NOW.getTime() + 600_000),
      status: 'rate_limited',
    })
    expect(await enrichGravlWorkout('alice', client, 'a', deps)).toBe('skipped')
    vi.useRealTimers()
    expect(client.getWorkout).not.toHaveBeenCalled()
    expect(deps.auditInfo).toHaveBeenCalled()
  })

  it('skips a re-delivered workout whose copy is already tombstoned, without spending a request', async () => {
    const client = makeClient()
    const deps = enrichDeps(null)
    deps.findDeletedActivityByExternalId.mockResolvedValue({ id: 'act-1' })
    expect(await enrichGravlWorkout('alice', client, 'a', deps)).toBe('skipped')
    expect(deps.findDeletedActivityByExternalId).toHaveBeenCalledWith('alice', 'gravl', 'gravl-workout-a')
    expect(client.getAccessToken).not.toHaveBeenCalled()
    expect(client.getWorkout).not.toHaveBeenCalled()
    expect(deps.processWorkout).not.toHaveBeenCalled()
    expect(deps.auditInfo).toHaveBeenCalledWith(
      'alice',
      'sync',
      'Gravl enrichment skipped - row is tombstoned',
      {
        workout_id: 'a',
      },
    )
  })

  it('fetches a workout whose tombstone is a retracted empty import, since it may have sets now', async () => {
    const client = makeClient()
    const deps = enrichDeps(null, vi.fn().mockResolvedValue('updated'))
    deps.findDeletedActivityByExternalId.mockResolvedValue({ data: { sets: [] }, id: 'act-1' })
    expect(await enrichGravlWorkout('alice', client, 'a', deps)).toBe('updated')
    expect(client.getWorkout).toHaveBeenCalledWith('gat', 'a')
    expect(deps.processWorkout).toHaveBeenCalledWith('alice', expect.objectContaining({ id: 'a' }))
    expect(deps.auditInfo).not.toHaveBeenCalled()
  })

  it('fetches the detail as usual when no tombstone exists', async () => {
    const client = makeClient()
    const deps = enrichDeps(null)
    expect(await enrichGravlWorkout('alice', client, 'a', deps)).toBe('enriched')
    expect(client.getWorkout).toHaveBeenCalledWith('gat', 'a')
    expect(deps.processWorkout).toHaveBeenCalledWith('alice', expect.objectContaining({ id: 'a' }))
  })
})

describe('helpers', () => {
  it('prefers Retry-After over the fallback hold', () => {
    expect(calculateRetryAfter(NOW, 30)).toEqual(new Date('2026-09-03T10:00:30Z'))
    expect(calculateRetryAfter(NOW)).toEqual(new Date('2026-09-03T10:05:00Z'))
    expect(calculateRetryAfter(NOW, 0)).toEqual(new Date('2026-09-03T10:05:00Z'))
  })

  it('only treats a future rate_limited hold as limiting', () => {
    expect(isRateLimited(null)).toBe(false)
    expect(
      isRateLimited({
        data_type: 'workouts',
        provider: 'gravl',
        retry_after: new Date(0),
        status: 'rate_limited',
      }),
    ).toBe(false)
  })
})
