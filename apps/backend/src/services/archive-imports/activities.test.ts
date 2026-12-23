import { describe, expect, it, vi } from 'vitest'

import type { ArchiveImportContext } from './types.ts'

import { type ImportedActivity, importActivitiesOnce } from './activities.ts'

const activity = (id: string, start: string, end: string): ImportedActivity => ({
  activity_type: 'sleep',
  end_time: new Date(end),
  external_id: id,
  source: 'withings',
  start_time: new Date(start),
})

const setup = (states: Record<string, 'live' | 'deleted'>, equivalent: string[] = []) => {
  const onActivityMutated = vi.fn()
  const ctx = {
    deps: {
      db: { findActivityStates: vi.fn(async () => new Map(Object.entries(states))) },
      onActivityMutated,
    },
    user: 'alice',
  } as unknown as ArchiveImportContext
  const writer = {
    findEquivalentActivity: vi.fn(async (_user: string, a: { start_time: Date }) =>
      equivalent.includes(a.start_time.toISOString())
        ? { id: 'x', source: 'oura', start_time: a.start_time }
        : null,
    ),
    insertActivity: vi.fn(async () => 'new-id'),
  }
  return { ctx, onActivityMutated, writer }
}

describe('importActivitiesOnce', () => {
  it('stores the new ones, counts the known and deleted, and runs deduction over the span stored', async () => {
    const { ctx, onActivityMutated, writer } = setup({ live: 'live', gone: 'deleted' }, [
      '2026-01-03T22:00:00.000Z',
    ])
    const outcome = await importActivitiesOnce(ctx, writer, {
      activities: [
        activity('live', '2026-01-01T22:00:00Z', '2026-01-02T06:00:00Z'),
        activity('gone', '2026-01-02T22:00:00Z', '2026-01-03T06:00:00Z'),
        activity('twin', '2026-01-03T22:00:00Z', '2026-01-04T06:00:00Z'),
        activity('new1', '2026-01-04T22:00:00Z', '2026-01-05T06:00:00Z'),
        activity('new2', '2026-01-05T22:00:00Z', '2026-01-06T06:00:00Z'),
      ],
      label: 'nights',
      note: '1 row left out',
      source: 'withings',
    })
    expect(writer.insertActivity).toHaveBeenCalledTimes(2)
    expect(onActivityMutated).toHaveBeenCalledWith(
      'alice',
      '*',
      new Date('2026-01-04T22:00:00Z'),
      new Date('2026-01-06T06:00:00Z'),
    )
    expect(outcome).toEqual({
      message: '2 nights imported, 2 already in Aurboda; 1 deleted in Aurboda; 1 row left out',
      outcome: 'imported',
    })
  })

  it('runs no deduction when nothing was stored', async () => {
    const { ctx, onActivityMutated, writer } = setup({ a: 'live' })
    const outcome = await importActivitiesOnce(ctx, writer, {
      activities: [activity('a', '2026-01-01T22:00:00Z', '2026-01-02T06:00:00Z')],
      label: 'fasts',
      source: 'zero',
    })
    expect(onActivityMutated).not.toHaveBeenCalled()
    expect(outcome.outcome).toBe('duplicate')
  })
})
