import type { UserSettingsResponse } from '@aurboda/api-spec'

import { describe, expect, it, vi } from 'vitest'

import { clearLegacyPref, type DraftStorage, REST_LENGTH_KEY, WEIGHT_STEP_KEY } from './draftStorage'
import { createLegacyPrefsCarrier, legacyPrefsUpdate, strengthPrefs } from './prefsModel'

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

const server = (
  strength_rest_seconds = 120,
  strength_weight_step = 2.5,
  strength_weight_unit: 'kg' | 'lb' = 'kg',
) => ({
  strength_rest_seconds,
  strength_weight_step,
  strength_weight_unit,
})

describe('legacyPrefsUpdate', () => {
  it('carries a non-default browser value over a setting at its default', () => {
    expect(legacyPrefsUpdate(server(), { rest_s: 90, weight_step: 5 })).toEqual({
      strength_rest_seconds: 90,
      strength_weight_step: 5,
    })
  })

  it('carries nothing over a setting already chosen on the server', () => {
    expect(legacyPrefsUpdate(server(180, 1), { rest_s: 90, weight_step: 5 })).toBeNull()
  })

  it('carries nothing when the browser value is the default or missing', () => {
    expect(legacyPrefsUpdate(server(), { rest_s: 120, weight_step: 2.5 })).toBeNull()
    expect(legacyPrefsUpdate(server(), {})).toBeNull()
  })

  it("carries no weight step into lb, since the browser's step was in kg", () => {
    expect(legacyPrefsUpdate(server(120, 5, 'lb'), { rest_s: 90, weight_step: 1 })).toEqual({
      strength_rest_seconds: 90,
    })
  })

  it('judges each field on its own', () => {
    expect(legacyPrefsUpdate(server(180), { rest_s: 90, weight_step: 5 })).toEqual({
      strength_weight_step: 5,
    })
    expect(legacyPrefsUpdate(server(120, 1), { rest_s: 90, weight_step: 5 })).toEqual({
      strength_rest_seconds: 90,
    })
  })
})

describe('strengthPrefs', () => {
  it('uses the browser value, else the default, before the settings load', () => {
    expect(strengthPrefs(undefined, { rest_s: 90 }, {})).toEqual({
      rest_s: 90,
      weight_step: 2.5,
      weight_unit: 'kg',
    })
  })

  it('uses the server value once loaded, unless it is the default and the browser value differs', () => {
    expect(strengthPrefs(server(180, 1), { rest_s: 90, weight_step: 5 }, {})).toEqual({
      rest_s: 180,
      weight_step: 1,
      weight_unit: 'kg',
    })
    expect(strengthPrefs(server(), { rest_s: 90 }, {})).toMatchObject({ rest_s: 90, weight_step: 2.5 })
    expect(strengthPrefs(server(240, 0.5), {}, {})).toMatchObject({ rest_s: 240, weight_step: 0.5 })
  })

  it('always uses a value chosen on the page', () => {
    const chosen = { rest_s: 60, weight_step: 0.5 }
    expect(strengthPrefs(undefined, { rest_s: 90 }, chosen)).toEqual({ ...chosen, weight_unit: 'kg' })
    expect(strengthPrefs(server(180, 1), {}, chosen)).toEqual({ ...chosen, weight_unit: 'kg' })
  })

  it('gives the unit, and a step the unit offers', () => {
    expect(strengthPrefs(server(120, 10, 'lb'), { weight_step: 1 }, {})).toEqual({
      rest_s: 120,
      weight_step: 10,
      weight_unit: 'lb',
    })
    expect(strengthPrefs(server(120, 0.5, 'lb'), {}, {}).weight_step).toBe(5)
    expect(strengthPrefs(server(120, 10), {}, {}).weight_step).toBe(2.5)
  })
})

describe('createLegacyPrefsCarrier', () => {
  const saved = { strength_rest_seconds: 90 } as UserSettingsResponse

  it('saves the carried values once, hands the answer on, and removes the keys', async () => {
    const carry = createLegacyPrefsCarrier()
    const storage = memory({ [REST_LENGTH_KEY]: '90', [WEIGHT_STEP_KEY]: '2.5' })
    const save = vi.fn().mockResolvedValue(saved)
    const onSaved = vi.fn()

    await carry({ onSaved, save, server: server(), storage, user: 'alice' })

    expect(save).toHaveBeenCalledExactlyOnceWith({ strength_rest_seconds: 90 })
    expect(onSaved).toHaveBeenCalledWith(saved)
    expect(storage.data).toEqual({})
  })

  it('does nothing on a second call for the same user', async () => {
    const carry = createLegacyPrefsCarrier()
    const save = vi.fn().mockResolvedValue(saved)
    await carry({
      onSaved: vi.fn(),
      save,
      server: server(),
      storage: memory({ [REST_LENGTH_KEY]: '90' }),
      user: 'a',
    })
    const storage = memory({ [REST_LENGTH_KEY]: '60' })

    await carry({ onSaved: vi.fn(), save, server: server(), storage, user: 'a' })

    expect(save).toHaveBeenCalledOnce()
    expect(storage.data).toEqual({ [REST_LENGTH_KEY]: '60' })
  })

  it('removes the keys without saving when nothing needs carrying', async () => {
    const carry = createLegacyPrefsCarrier()
    const storage = memory({ [REST_LENGTH_KEY]: '90', [WEIGHT_STEP_KEY]: '5' })
    const save = vi.fn()

    await carry({ onSaved: vi.fn(), save, server: server(180, 1), storage, user: 'alice' })

    expect(save).not.toHaveBeenCalled()
    expect(storage.data).toEqual({})
  })

  it('keeps the keys when the save fails', async () => {
    const carry = createLegacyPrefsCarrier()
    const storage = memory({ [WEIGHT_STEP_KEY]: '5' })
    const onSaved = vi.fn()

    await carry({
      onSaved,
      save: vi.fn().mockRejectedValue(new Error('offline')),
      server: server(),
      storage,
      user: 'a',
    })

    expect(onSaved).not.toHaveBeenCalled()
    expect(storage.data).toEqual({ [WEIGHT_STEP_KEY]: '5' })
  })

  it('does not carry a value over one chosen on the page since a failed try', async () => {
    const storage = memory({ [REST_LENGTH_KEY]: '90' })
    await createLegacyPrefsCarrier()({
      onSaved: vi.fn(),
      save: vi.fn().mockRejectedValue(new Error('offline')),
      server: server(),
      storage,
      user: 'a',
    })

    clearLegacyPref('rest_s', storage)
    const save = vi.fn()
    await createLegacyPrefsCarrier()({ onSaved: vi.fn(), save, server: server(), storage, user: 'a' })

    expect(save).not.toHaveBeenCalled()
  })

  it('does not count a call without keys as the one try', async () => {
    const carry = createLegacyPrefsCarrier()
    const save = vi.fn().mockResolvedValue(saved)

    await carry({ onSaved: vi.fn(), save, server: server(), storage: memory(), user: 'alice' })
    expect(save).not.toHaveBeenCalled()

    await carry({
      onSaved: vi.fn(),
      save,
      server: server(),
      storage: memory({ [REST_LENGTH_KEY]: '90' }),
      user: 'alice',
    })
    expect(save).toHaveBeenCalledExactlyOnceWith({ strength_rest_seconds: 90 })
  })
})
