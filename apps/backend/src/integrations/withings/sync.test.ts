import { AxiosError } from 'axios'
import { describe, expect, it, vi } from 'vitest'

import type { SyncState } from '../../db/types.ts'
import type { WithingsClient } from './client.ts'
import type { WithingsMeasureGroup, WithingsMeasureQuery } from './types.ts'

vi.mock('../../services/calorie-computation.ts', () => ({ triggerCalorieComputation: vi.fn() }))

import { withingsApiError } from './client.ts'
import {
  incrementalQuery,
  syncWithingsHistoryStep,
  syncWithingsMeasurements,
  type WithingsSyncDeps,
} from './sync.ts'

const NOW = new Date('2026-12-19T10:00:00Z')
const unix = (iso: string) => Date.parse(iso) / 1000

const weighIn = (iso: string): WithingsMeasureGroup => ({
  category: 1,
  date: unix(iso),
  grpid: 1,
  measures: [{ type: 1, unit: -1, value: 725 }],
})

const makeClient = (answer: WithingsMeasureGroup[] | Error = []) => {
  const getMeasureGroups = vi.fn(async (_token: string, _query: WithingsMeasureQuery) => {
    if (answer instanceof Error) throw answer
    return answer
  })
  const client = { getAccessToken: vi.fn(async () => 'tok'), getMeasureGroups } as unknown as WithingsClient
  return { client, getMeasureGroups }
}

const makeDeps = (state: SyncState | null, written = 1) => {
  const deps = {
    auditError: vi.fn(),
    auditInfo: vi.fn(),
    getSyncState: vi.fn(async () => state),
    now: () => NOW,
    onWritten: vi.fn(async () => {}),
    setSyncHistory: vi.fn(async () => {}),
    upsertSyncState: vi.fn(async () => {}),
    writePoints: vi.fn(async () => ({ already: 0, written })),
  }
  return deps as typeof deps & WithingsSyncDeps
}

const synced = (overrides: Partial<SyncState> = {}): SyncState => ({
  data_type: 'measurements',
  last_sync_time: new Date('2026-12-19T08:00:00Z'),
  provider: 'withings',
  status: 'idle',
  updated_at: new Date('2026-12-19T08:00:00Z'),
  ...overrides,
})

describe('syncWithingsMeasurements', () => {
  it('reads the last 365 days on a first sync and leaves the history cursor at its start', async () => {
    const { client, getMeasureGroups } = makeClient([weighIn('2026-12-18T07:00:00Z')])
    const deps = makeDeps(null)
    const result = await syncWithingsMeasurements('alice', client, {}, deps)

    expect(result).toEqual({
      groups_processed: 1,
      points_written: 1,
      status: 'success',
      written: { from: new Date('2026-12-18T07:00:00Z'), to: new Date('2026-12-18T07:00:00Z') },
    })
    expect(getMeasureGroups.mock.calls[0][1]).toEqual({
      enddate: unix('2026-12-19T10:00:00Z'),
      startdate: unix('2025-12-19T10:00:00Z'),
    })
    expect(deps.writePoints).toHaveBeenCalledWith('alice', [
      { metric: 'weight', source: 'withings', time: new Date('2026-12-18T07:00:00Z'), value: 72.5 },
    ])
    expect(deps.onWritten).toHaveBeenCalled()
    expect(deps.upsertSyncState).toHaveBeenLastCalledWith(
      'alice',
      expect.objectContaining({ last_sync_time: NOW, status: 'idle' }),
    )
    expect(deps.setSyncHistory).toHaveBeenCalledWith('alice', 'withings', 'measurements', {
      cursor: new Date('2025-12-19T10:00:00Z'),
      version: null,
    })
  })

  it('asks for what changed since a day before the last sync afterwards', async () => {
    const { client, getMeasureGroups } = makeClient()
    const deps = makeDeps(synced())
    await syncWithingsMeasurements('alice', client, {}, deps)
    expect(getMeasureGroups.mock.calls[0][1]).toEqual({ lastupdate: unix('2026-12-18T08:00:00Z') })
    expect(deps.setSyncHistory).not.toHaveBeenCalled()
    expect(deps.writePoints).not.toHaveBeenCalled()
  })

  it('answers no written span when every point was there already', async () => {
    const { client } = makeClient([weighIn('2026-12-18T07:00:00Z')])
    const deps = makeDeps(synced(), 0)
    const result = await syncWithingsMeasurements('alice', client, {}, deps)
    expect(result).toEqual({ groups_processed: 1, points_written: 0, status: 'success' })
    expect(deps.onWritten).not.toHaveBeenCalled()
  })

  it('holds the sync for ten minutes when Withings answers 601', async () => {
    const { client } = makeClient(withingsApiError('Withings status 601', 601))
    const deps = makeDeps(synced())
    const result = await syncWithingsMeasurements('alice', client, {}, deps)
    expect(result).toMatchObject({ retry_after: '2026-12-19T10:10:00.000Z', status: 'rate_limited' })
    expect(deps.upsertSyncState).toHaveBeenLastCalledWith(
      'alice',
      expect.objectContaining({ retry_after: new Date('2026-12-19T10:10:00Z'), status: 'rate_limited' }),
    )
  })

  it('skips while a rate-limit hold is in force', async () => {
    const { client, getMeasureGroups } = makeClient()
    const deps = makeDeps(synced({ retry_after: new Date('2099-01-01T00:00:00Z'), status: 'rate_limited' }))
    const result = await syncWithingsMeasurements('alice', client, {}, deps)
    expect(result.status).toBe('skipped')
    expect(getMeasureGroups).not.toHaveBeenCalled()
  })

  it('records a refused token as an auth failure', async () => {
    const { client } = makeClient(withingsApiError('Withings status 401', 401))
    const deps = makeDeps(synced())
    const result = await syncWithingsMeasurements('alice', client, {}, deps)
    expect(result.status).toBe('error')
    expect(deps.upsertSyncState).toHaveBeenLastCalledWith(
      'alice',
      expect.objectContaining({ auth_failed_at: NOW, status: 'error' }),
    )
  })
})

describe('a failure that says nothing about the grant', () => {
  it.each([
    ['a timeout', new AxiosError('timeout of 30000ms exceeded', AxiosError.ECONNABORTED)],
    ['a refused redirect', withingsApiError('Withings HTTP 302', 302)],
    ['endless paging', withingsApiError('Withings kept paging past 500 pages', -1)],
  ])('%s records an error without an auth failure', async (_name, error) => {
    const { client } = makeClient(error)
    const deps = makeDeps(synced())
    const result = await syncWithingsMeasurements('alice', client, {}, deps)
    expect(result).toMatchObject({ error: error.message, status: 'error' })
    expect(deps.upsertSyncState).toHaveBeenLastCalledWith(
      'alice',
      expect.objectContaining({ auth_failed_at: undefined, error_message: error.message, status: 'error' }),
    )
  })
})

describe('incrementalQuery', () => {
  const last = new Date('2026-12-19T08:00:00Z')

  it('widens to a notified start within the last 30 days', () => {
    expect(incrementalQuery(last, NOW, { end: NOW, start: new Date('2026-12-10T00:00:00Z') })).toEqual({
      lastupdate: unix('2026-12-10T00:00:00Z'),
    })
  })

  it('clamps a notified start to 30 days back and never narrows the overlap', () => {
    expect(incrementalQuery(last, NOW, { end: NOW, start: new Date('2020-01-01T00:00:00Z') })).toEqual({
      lastupdate: unix('2026-11-19T10:00:00Z'),
    })
    expect(incrementalQuery(last, NOW, { end: NOW, start: new Date('2030-01-01T00:00:00Z') })).toEqual({
      lastupdate: unix('2026-12-18T08:00:00Z'),
    })
  })
})

describe('syncWithingsHistoryStep', () => {
  it('reads the year before the cursor and moves the cursor back', async () => {
    const { client, getMeasureGroups } = makeClient()
    const deps = makeDeps(synced({ history_cursor: new Date('2025-12-19T10:00:00Z') }))
    await expect(syncWithingsHistoryStep('alice', client, deps)).resolves.toBe('advanced')
    expect(getMeasureGroups.mock.calls[0][1]).toEqual({
      enddate: unix('2025-12-19T10:00:00Z'),
      startdate: unix('2024-12-19T10:00:00Z'),
    })
    expect(deps.setSyncHistory).toHaveBeenCalledWith('alice', 'withings', 'measurements', {
      cursor: new Date('2024-12-19T10:00:00Z'),
      version: null,
    })
  })

  it('stops at 2009 and marks the history done', async () => {
    const { client, getMeasureGroups } = makeClient()
    const deps = makeDeps(synced({ history_cursor: new Date('2009-06-01T00:00:00Z') }))
    await expect(syncWithingsHistoryStep('alice', client, deps)).resolves.toBe('done')
    expect(getMeasureGroups.mock.calls[0][1]).toMatchObject({ startdate: unix('2009-01-01T00:00:00Z') })
    expect(deps.setSyncHistory).toHaveBeenCalledWith('alice', 'withings', 'measurements', {
      cursor: new Date('2009-01-01T00:00:00Z'),
      version: 1,
    })
  })

  it('waits until ten minutes after the last call for this user', async () => {
    const { client, getMeasureGroups } = makeClient()
    const deps = makeDeps(
      synced({
        history_cursor: new Date('2025-12-19T10:00:00Z'),
        updated_at: new Date('2026-12-19T09:55:00Z'),
      }),
    )
    await expect(syncWithingsHistoryStep('alice', client, deps)).resolves.toBe('waiting')
    expect(getMeasureGroups).not.toHaveBeenCalled()
  })

  it('waits ten minutes after a failed window too, then tries the same one again', async () => {
    const { client, getMeasureGroups } = makeClient(new Error('Withings status 503'))
    const before = synced({
      error_message: 'an earlier error',
      history_cursor: new Date('2025-12-19T10:00:00Z'),
      status: 'error',
    })
    let state = before
    let now = NOW
    const deps: WithingsSyncDeps = {
      ...makeDeps(null),
      getSyncState: async () => state,
      now: () => now,
      setSyncHistory: async (_user, _provider, _dataType, { cursor, version }) => {
        state = {
          ...state,
          history_cursor: cursor ?? undefined,
          history_version: version ?? undefined,
          updated_at: now,
        }
      },
    }

    await expect(syncWithingsHistoryStep('alice', client, deps)).resolves.toBe('failed')
    expect(state).toEqual({ ...before, history_version: undefined, updated_at: NOW })
    expect(deps.upsertSyncState).not.toHaveBeenCalled()

    now = new Date('2026-12-19T10:09:00Z')
    await expect(syncWithingsHistoryStep('alice', client, deps)).resolves.toBe('waiting')
    expect(getMeasureGroups).toHaveBeenCalledTimes(1)

    now = new Date('2026-12-19T10:10:00Z')
    await expect(syncWithingsHistoryStep('alice', client, deps)).resolves.toBe('failed')
    expect(getMeasureGroups).toHaveBeenCalledTimes(2)
    expect(getMeasureGroups.mock.calls[1]).toEqual(getMeasureGroups.mock.calls[0])
  })

  it('answers failed when the failure cannot be stored either', async () => {
    const { client } = makeClient(new Error('db down'))
    const deps = makeDeps(synced({ history_cursor: new Date('2025-12-19T10:00:00Z') }))
    deps.setSyncHistory.mockRejectedValue(new Error('db down'))
    await expect(syncWithingsHistoryStep('alice', client, deps)).resolves.toBe('failed')
  })

  it('does nothing once the history is done', async () => {
    const { client, getMeasureGroups } = makeClient()
    const deps = makeDeps(synced({ history_cursor: new Date('2009-01-01T00:00:00Z'), history_version: 1 }))
    await expect(syncWithingsHistoryStep('alice', client, deps)).resolves.toBe('done')
    expect(getMeasureGroups).not.toHaveBeenCalled()
  })
})
