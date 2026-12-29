import { defaultStrengthHoldTimer, type Timer, type UpdateSettingsInput } from '@aurboda/api-spec'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import type { WeightUnit } from '../utils/weightUnit'

import { draftFromTimer, timerFromDraft } from '../pages/ActivityTypeMeta/timerEditor'
import { clearLegacyPref } from '../pages/Strength/draftStorage'
import { weightSteps } from '../pages/Strength/formModel'
import { strengthPrefs } from '../pages/Strength/prefsModel'
import { formatClock, REST_LENGTHS_S } from '../pages/Strength/restTimer'
import { fetchUserSettings, requestErrorMessage, updateUserSettings } from '../state/api'
import { auth } from '../state/auth'
import { holdTimerDraft, holdTimerSummary } from './HoldTimer/holdModel'
import { type SaveStatus, SaveStatusIndicator } from './SaveStatusIndicator'
import { SettingsSection } from './SettingsSection'
import { SoundPicker, TimerEditor } from './TimerPlayer/TimerEditor'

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
  const [editingHold, setEditingHold] = useState(false)
  const prefs = strengthPrefs(settings, {}, {})
  const holdTimer: Timer = settings?.strength_hold_timer ?? defaultStrengthHoldTimer
  const holdIsDefault = holdTimer.id === defaultStrengthHoldTimer.id

  const save = async (update: UpdateSettingsInput): Promise<boolean> => {
    setStatus({ status: 'saving' })
    try {
      const result = await updateUserSettings(update)
      queryClient.setQueryData(['userSettings'], result)
      setStatus({ status: 'saved', time: new Date() })
      return true
    } catch (err) {
      setStatus({ error: requestErrorMessage(err, 'Failed to save'), status: 'error' })
      return false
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

  const saveHoldTimer = async (draft: Parameters<typeof timerFromDraft>[0]) => {
    const checked = timerFromDraft(draft)
    if ('error' in checked) {
      setStatus({ error: checked.error, status: 'error' })
      return
    }
    if (await save({ strength_hold_timer: checked.timer })) setEditingHold(false)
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
        <label for="strength-rest-sound">Sound when rest ends</label>
        <SoundPicker
          id="strength-rest-sound"
          label="Sound when rest ends"
          value={settings?.strength_rest_sound ?? null}
          allowNone
          onChange={(sound) => void save({ strength_rest_sound: sound })}
        />
        <p class="field-description">
          Played when the rest timer of a live session reaches zero, besides the vibration; None only
          vibrates.
        </p>
      </div>
      <div class="form-field">
        <h3>Hold timer</h3>
        <p>{holdTimerSummary(holdTimer)}</p>
        <p class="field-description">
          Time it on a timed set (a plank, a dead hang) plays it, unless the exercise has a hold timer of its
          own. The goal, where the end sound rings, comes from the set: the planned time, the seconds typed,
          else the last hold.
        </p>
        {editingHold ? (
          <TimerEditor
            initial={holdIsDefault ? holdTimerDraft(holdTimer, false) : draftFromTimer(holdTimer)}
            saving={status.status === 'saving'}
            error={status.status === 'error' ? (status.error ?? '') : ''}
            withLength={false}
            onSave={(draft) => void saveHoldTimer(draft)}
            onCancel={() => setEditingHold(false)}
          />
        ) : (
          <div class="strength-hold-timer-actions">
            <button type="button" class="btn-secondary" onClick={() => setEditingHold(true)}>
              Edit hold timer
            </button>
            {!holdIsDefault && (
              <button
                type="button"
                class="btn-secondary"
                onClick={() => void save({ strength_hold_timer: null })}
              >
                Reset to the built-in one
              </button>
            )}
          </div>
        )}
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
              {s} {prefs.weight_unit}
            </option>
          ))}
        </select>
        <p class="field-description">How much the − and + buttons of a set's weight take away and add.</p>
      </div>
    </SettingsSection>
  )
}
