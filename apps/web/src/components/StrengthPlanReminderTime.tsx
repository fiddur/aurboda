import { defaultStrengthPlanReminderTime } from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import axios from 'axios'
import { useState } from 'preact/hooks'

import { fetchUserSettings, updateUserSettings } from '../state/api'
import { auth } from '../state/auth'
import { apiErrorText } from '../utils/profile'
import { snapStreakTime } from './goalStreakTimes'
import { type SaveStatus, SaveStatusIndicator } from './SaveStatusIndicator'

const saveError = (err: unknown): string =>
  axios.isAxiosError(err)
    ? apiErrorText((err.response?.data as { error?: unknown } | undefined)?.error, err.message)
    : err instanceof Error
      ? err.message
      : 'Failed to save'

export function StrengthPlanReminderTime() {
  const queryClient = useQueryClient()
  const { data: settings } = useQuery({
    enabled: !!auth.value.token,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ status: 'idle' })

  const save = useMutation({
    mutationFn: (strength_plan_reminder_time: string) => updateUserSettings({ strength_plan_reminder_time }),
    onError: (err) => setSaveStatus({ error: saveError(err), status: 'error' }),
    onMutate: () => setSaveStatus({ status: 'saving' }),
    onSuccess: (result) => {
      queryClient.setQueryData(['userSettings'], result)
      setSaveStatus({ status: 'saved', time: new Date() })
    },
  })

  if (!settings) return null
  const stored = settings.strength_plan_reminder_time ?? defaultStrengthPlanReminderTime

  return (
    <div class="goal-streak-times">
      <div class="field-header-row">
        <p class="field-description">
          A strength workout planned for a day is reminded from this time until a session of it starts.
        </p>
        <SaveStatusIndicator state={saveStatus} />
      </div>
      <div class="goal-streak-time">
        <span>Planned workout reminder</span>
        <input
          type="time"
          step={300}
          aria-label="Planned workout reminder time"
          value={stored}
          onChange={(e) => {
            const time = snapStreakTime((e.target as HTMLInputElement).value)
            if (time !== null && time !== stored) save.mutate(time)
          }}
        />
      </div>
    </div>
  )
}
