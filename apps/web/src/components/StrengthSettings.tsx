import type { UpdateSettingsInput } from '@aurboda/api-spec'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { clearLegacyPref } from '../pages/Strength/draftStorage'
import { weightSteps } from '../pages/Strength/formModel'
import { strengthPrefs } from '../pages/Strength/prefsModel'
import { formatClock, REST_LENGTHS_S } from '../pages/Strength/restTimer'
import { fetchUserSettings, updateUserSettings } from '../state/api'
import { auth } from '../state/auth'
import { unitLabel, type WeightUnit } from '../utils/weightUnit'
import { type SaveStatus, SaveStatusIndicator } from './SaveStatusIndicator'
import { SettingsSection } from './SettingsSection'

const UNITS: { label: string; value: WeightUnit }[] = [
  { label: 'Kilograms (kg)', value: 'kg' },
  { label: 'Pounds (lb)', value: 'lb' },
]

export function StrengthSettings() {
  const queryClient = useQueryClient()
  const { data: settings, isLoading } = useQuery({
    enabled: Boolean(auth.value.token),
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })
  const [status, setStatus] = useState<SaveStatus>({ status: 'idle' })
  const prefs = strengthPrefs(settings, {}, {})

  const save = async (update: UpdateSettingsInput) => {
    setStatus({ status: 'saving' })
    try {
      const result = await updateUserSettings(update)
      queryClient.setQueryData(['userSettings'], result)
      setStatus({ status: 'saved', time: new Date() })
    } catch (err) {
      setStatus({ error: err instanceof Error ? err.message : 'Failed to save', status: 'error' })
    }
  }

  const chooseUnit = (unit: WeightUnit) => {
    clearLegacyPref('weight_step')
    void save({ strength_weight_step: null, strength_weight_unit: unit })
  }

  const chooseRest = (seconds: number) => {
    clearLegacyPref('rest_s')
    void save({ strength_rest_seconds: seconds })
  }

  const chooseStep = (step: number) => {
    clearLegacyPref('weight_step')
    void save({ strength_weight_step: step })
  }

  return (
    <SettingsSection
      id="strength"
      title="Strength"
      description="How the strength pages log and show your sets. Changes save automatically."
      headerExtra={<SaveStatusIndicator state={status} />}
      isLoading={isLoading}
    >
      <fieldset class="form-field">
        <legend>Weight unit</legend>
        {UNITS.map((u) => (
          <label key={u.value} class="checkbox-field">
            <input
              type="radio"
              name="strength-weight-unit"
              checked={prefs.weight_unit === u.value}
              onChange={() => chooseUnit(u.value)}
            />
            <span>{u.label}</span>
          </label>
        ))}
        <p class="field-description">
          The live session, sessions, plans, exercises and the strength score show and take weights in this
          unit; goals, the feed, challenges and shared pages stay in kg. Weights are always stored in kg, so
          changing the unit changes nothing that is logged. Changing it sets the weight step to the unit's
          default.
        </p>
      </fieldset>
      <div class="form-field">
        <label for="strength-rest-length">Rest after a set</label>
        <select
          id="strength-rest-length"
          value={String(prefs.rest_s)}
          onChange={(e) => chooseRest(Number((e.target as HTMLSelectElement).value))}
        >
          {REST_LENGTHS_S.map((s) => (
            <option key={s} value={String(s)}>
              {formatClock(s)}
            </option>
          ))}
        </select>
        <p class="field-description">How long the rest timer of a live session runs after each logged set.</p>
      </div>
      <div class="form-field">
        <label for="strength-weight-step">Weight step</label>
        <select
          id="strength-weight-step"
          value={String(prefs.weight_step)}
          onChange={(e) => chooseStep(Number((e.target as HTMLSelectElement).value))}
        >
          {weightSteps(prefs.weight_unit).map((s) => (
            <option key={s} value={String(s)}>
              {s} {unitLabel(prefs.weight_unit)}
            </option>
          ))}
        </select>
        <p class="field-description">How much the − and + buttons of a set's weight take away and add.</p>
      </div>
    </SettingsSection>
  )
}
