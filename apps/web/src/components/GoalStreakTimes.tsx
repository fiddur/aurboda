import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import axios from 'axios'
import { useState } from 'preact/hooks'

import type { UpdateSettingsInput } from '../state/api'

import { fetchUserSettings, updateUserSettings } from '../state/api'
import { auth } from '../state/auth'
import { apiErrorText } from '../utils/profile'
import {
  type StreakTimeRow,
  type StreakTimeSlot,
  streakTimeRow,
  streakTimeSlots,
  streakTimesUpdate,
} from './goalStreakTimes'
import { snapToFiveMinutes } from './reminderTime'
import { type SaveStatus, SaveStatusIndicator } from './SaveStatusIndicator'

const SLOT_LABELS: Record<StreakTimeSlot, string> = { last_call: 'Last call', morning: 'Morning plan' }

const saveError = (err: unknown): string =>
  axios.isAxiosError(err)
    ? apiErrorText((err.response?.data as { error?: unknown } | undefined)?.error, err.message)
    : err instanceof Error
      ? err.message
      : 'Failed to save'

export function GoalStreakTimes() {
  const queryClient = useQueryClient()
  const { data: settings } = useQuery({
    enabled: !!auth.value.token,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })
  const [remembered, setRemembered] = useState<Partial<Record<StreakTimeSlot, string>>>({})
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ status: 'idle' })

  const save = useMutation({
    mutationFn: (params: UpdateSettingsInput) => updateUserSettings(params),
    onError: (err) => setSaveStatus({ error: saveError(err), status: 'error' }),
    onMutate: () => setSaveStatus({ status: 'saving' }),
    onSuccess: (result) => {
      queryClient.setQueryData(['userSettings'], result)
      setSaveStatus({ status: 'saved', time: new Date() })
    },
  })

  if (!settings) return null
  const stored = settings.goal_streak_reminders

  const saveRow = (slot: StreakTimeSlot, row: StreakTimeRow) => {
    setRemembered((current) => ({ ...current, [slot]: row.time }))
    save.mutate({ goal_streak_reminders: streakTimesUpdate(stored, slot, row) })
  }

  return (
    <div class="reminder-times">
      <div class="field-header-row">
        <p class="field-description">
          The morning plan lists the streaks you can keep today. The last call follows only for what is still
          short.
        </p>
        <SaveStatusIndicator state={saveStatus} />
      </div>
      {streakTimeSlots.map((slot) => {
        const row = streakTimeRow(stored, remembered, slot)
        return (
          <div class="reminder-time" key={slot}>
            <label class="checkbox-field">
              <input
                type="checkbox"
                checked={row.on}
                onChange={(e) => saveRow(slot, { ...row, on: (e.target as HTMLInputElement).checked })}
              />
              <span>{SLOT_LABELS[slot]}</span>
            </label>
            <input
              type="time"
              step={300}
              aria-label={`${SLOT_LABELS[slot]} time`}
              value={row.time}
              disabled={!row.on}
              onChange={(e) => {
                const time = snapToFiveMinutes((e.target as HTMLInputElement).value)
                if (time !== null && time !== row.time) saveRow(slot, { ...row, time })
              }}
            />
          </div>
        )
      })}
    </div>
  )
}
