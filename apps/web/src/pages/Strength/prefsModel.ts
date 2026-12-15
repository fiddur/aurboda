import type { UpdateSettingsInput, UserSettingsResponse } from '@aurboda/api-spec'

import type { WeightUnit } from '../../utils/weightUnit'

import { clearLegacyPrefs, type DraftStorage, readLegacyPrefs } from './draftStorage'
import { DEFAULT_WEIGHT_STEP, defaultWeightStep, weightSteps } from './formModel'
import { DEFAULT_REST_S } from './restTimer'

export interface StrengthPrefs {
  rest_s: number
  weight_step: number
  weight_unit: WeightUnit
}

type ServerPrefs = Pick<
  UserSettingsResponse,
  'strength_rest_seconds' | 'strength_weight_step' | 'strength_weight_unit'
>
type LegacyPrefs = Partial<Pick<StrengthPrefs, 'rest_s' | 'weight_step'>>

const carried = (legacy: number | undefined, server: number, fallback: number): number | undefined =>
  legacy !== undefined && legacy !== fallback && server === fallback ? legacy : undefined

/**
 * What to carry from the browser into the settings: only a non-default value over a setting still at its default.
 * The browser's weight step was always in kg, so it is carried only while the unit is kg.
 */
export const legacyPrefsUpdate = (server: ServerPrefs, legacy: LegacyPrefs): UpdateSettingsInput | null => {
  const rest = carried(legacy.rest_s, server.strength_rest_seconds, DEFAULT_REST_S)
  const step =
    server.strength_weight_unit === 'kg'
      ? carried(legacy.weight_step, server.strength_weight_step, DEFAULT_WEIGHT_STEP)
      : undefined
  if (rest === undefined && step === undefined) return null
  return {
    ...(rest === undefined ? {} : { strength_rest_seconds: rest }),
    ...(step === undefined ? {} : { strength_weight_step: step }),
  }
}

/** A step the unit offers, else the unit's default, so the step picker always shows one of its choices. */
const unitStep = (step: number, unit: WeightUnit): number =>
  weightSteps(unit).includes(step) ? step : defaultWeightStep(unit)

/** The values to use: one chosen on this page, else the server's (with what is being carried over), else the browser's. */
export const strengthPrefs = (
  server: ServerPrefs | undefined,
  legacy: LegacyPrefs,
  chosen: Partial<Pick<StrengthPrefs, 'rest_s' | 'weight_step'>>,
): StrengthPrefs => {
  const base = server ? serverPrefs(server, legacy) : browserPrefs(legacy)
  return {
    rest_s: chosen.rest_s ?? base.rest_s,
    weight_step: unitStep(chosen.weight_step ?? base.weight_step, base.weight_unit),
    weight_unit: base.weight_unit,
  }
}

const serverPrefs = (server: ServerPrefs, legacy: LegacyPrefs): StrengthPrefs => {
  const update = legacyPrefsUpdate(server, legacy)
  return {
    rest_s: update?.strength_rest_seconds ?? server.strength_rest_seconds,
    weight_step: update?.strength_weight_step ?? server.strength_weight_step,
    weight_unit: server.strength_weight_unit,
  }
}

const browserPrefs = (legacy: LegacyPrefs): StrengthPrefs => ({
  rest_s: legacy.rest_s ?? DEFAULT_REST_S,
  weight_step: legacy.weight_step ?? DEFAULT_WEIGHT_STEP,
  weight_unit: 'kg',
})

interface CarryArgs {
  user: string
  server: ServerPrefs
  storage: DraftStorage | undefined
  save: (update: UpdateSettingsInput) => Promise<UserSettingsResponse>
  onSaved: (settings: UserSettingsResponse) => void
}

/**
 * Carries the browser's stored rest length and weight step into the settings once per user for the carrier's
 * lifetime, then removes them. A failed save keeps them, so the next page load tries again.
 */
export const createLegacyPrefsCarrier = () => {
  const tried = new Set<string>()
  return async ({ user, server, storage, save, onSaved }: CarryArgs): Promise<void> => {
    if (tried.has(user)) return
    const legacy = readLegacyPrefs(storage)
    if (!legacy.found) return
    tried.add(user)
    const update = legacyPrefsUpdate(server, legacy)
    try {
      if (update) onSaved(await save(update))
    } catch {
      return
    }
    clearLegacyPrefs(storage)
  }
}
