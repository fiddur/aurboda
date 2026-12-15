import { describe, expect, it } from 'vitest'

import type { SessionDraft } from './sessionModel'

import {
  clearLegacyPref,
  clearLegacyPrefs,
  clearLiveDraft,
  type DraftStorage,
  LIVE_DRAFT_KEY,
  LOG_DRAFT_KEY,
  readLegacyPrefs,
  readLiveDraft,
  readLogDraft,
  REST_LENGTH_KEY,
  WEIGHT_STEP_KEY,
  writeLiveDraft,
  writeLogDraft,
} from './draftStorage'

const memory = (initial: Record<string, string> = {}): DraftStorage & { data: Record<string, string> } => {
  const data = { ...initial }
  return {
    data,
    getItem: (k) => data[k] ?? null,
    removeItem: (k) => {
      delete data[k]
    },
    setItem: (k, v) => {
      data[k] = v
    },
  }
}

const throwing: DraftStorage = {
  getItem: () => {
    throw new Error('blocked')
  },
  removeItem: () => {
    throw new Error('blocked')
  },
  setItem: () => {
    throw new Error('blocked')
  },
}

const live: SessionDraft = {
  blocks: [
    { exercise: 'Squat', id: 'b1', planned: [], sets: [{ exercise: 'Squat', reps: 5, superset_id: 'x' }] },
  ],
  id: 'act1',
  last_set_at: '2026-11-10T17:30:00.000Z',
  rev: 3,
  saved_rev: 2,
  start_time: '2026-11-10T17:02:00.000Z',
}

describe('live draft', () => {
  it('round-trips', () => {
    const storage = memory()
    writeLiveDraft(live, storage)
    expect(readLiveDraft(storage)).toEqual(live)
    writeLiveDraft({ ...live, plan_id: 'plan1' }, storage)
    expect(readLiveDraft(storage)?.plan_id).toBe('plan1')
    clearLiveDraft(storage)
    expect(readLiveDraft(storage)).toBeUndefined()
  })

  it('drops a malformed, older or wrongly shaped draft', () => {
    for (const raw of [
      'not json',
      JSON.stringify({ draft: live, version: 0 }),
      JSON.stringify({ draft: { ...live, blocks: [{ exercise: 1 }] }, version: 1 }),
      JSON.stringify({ draft: { ...live, start_time: 'soon' }, version: 1 }),
      JSON.stringify({ draft: { ...live, plan_id: 7 }, version: 1 }),
    ]) {
      const storage = memory({ [LIVE_DRAFT_KEY]: raw })
      expect(readLiveDraft(storage)).toBeUndefined()
      expect(storage.data[LIVE_DRAFT_KEY]).toBeUndefined()
    }
  })

  it('never throws when storage is blocked', () => {
    expect(readLiveDraft(throwing)).toBeUndefined()
    expect(() => writeLiveDraft(live, throwing)).not.toThrow()
    expect(() => clearLiveDraft(throwing)).not.toThrow()
    expect(readLiveDraft(undefined)).toBeUndefined()
  })
})

describe('log draft', () => {
  it('round-trips and drops a bad one', () => {
    const storage = memory()
    const draft = { blocks: [], date: '2026-11-10', minutes: '60', time: '17:00' }
    writeLogDraft(draft, storage)
    expect(readLogDraft(storage)).toEqual(draft)
    storage.setItem(LOG_DRAFT_KEY, JSON.stringify({ draft: { ...draft, minutes: 60 }, version: 1 }))
    expect(readLogDraft(storage)).toBeUndefined()
  })
})

describe('legacy preferences', () => {
  it('reads the stored rest length and weight step', () => {
    const storage = memory({ [REST_LENGTH_KEY]: '90', [WEIGHT_STEP_KEY]: '5' })
    expect(readLegacyPrefs(storage)).toEqual({ found: true, rest_s: 90, weight_step: 5 })
  })

  it('reads one key alone', () => {
    expect(readLegacyPrefs(memory({ [WEIGHT_STEP_KEY]: '1' }))).toEqual({
      found: true,
      rest_s: undefined,
      weight_step: 1,
    })
  })

  it('finds a value that is no longer a choice, but gives no number for it', () => {
    expect(readLegacyPrefs(memory({ [REST_LENGTH_KEY]: '7', [WEIGHT_STEP_KEY]: '' }))).toEqual({
      found: true,
      rest_s: undefined,
      weight_step: undefined,
    })
  })

  it('finds nothing in empty or blocked storage', () => {
    expect(readLegacyPrefs(memory()).found).toBe(false)
    expect(readLegacyPrefs(throwing)).toEqual({ found: false })
  })

  it('clears both keys, and does not throw when storage is blocked', () => {
    const storage = memory({ [REST_LENGTH_KEY]: '90', [WEIGHT_STEP_KEY]: '5', other: 'x' })
    clearLegacyPrefs(storage)
    expect(storage.data).toEqual({ other: 'x' })
    expect(() => clearLegacyPrefs(throwing)).not.toThrow()
  })

  it('clears one key alone, and does not throw when storage is blocked', () => {
    const storage = memory({ [REST_LENGTH_KEY]: '90', [WEIGHT_STEP_KEY]: '5' })
    clearLegacyPref('rest_s', storage)
    expect(storage.data).toEqual({ [WEIGHT_STEP_KEY]: '5' })
    clearLegacyPref('weight_step', storage)
    expect(storage.data).toEqual({})
    expect(() => clearLegacyPref('rest_s', throwing)).not.toThrow()
  })
})
