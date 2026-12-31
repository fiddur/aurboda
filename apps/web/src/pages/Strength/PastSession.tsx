import type { ComponentChildren } from 'preact'

import { useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useEffect, useState } from 'preact/hooks'

import { useAccountStorage } from '../../state/account-storage'
import { addActivity, updateActivity } from '../../state/api'
import { useHeldPage } from '../../state/page-hold'
import { detailUrl, STRENGTH_TYPE } from './constants'
import { clearLogDraft, readLogDraft, writeLogDraft } from './draftStorage'
import { defaultTimes, sessionInterval, type SessionTimes } from './formModel'
import { invalidateStrengthQueries } from './queries'
import { BlocksEditor } from './SessionBlocks'
import { type ExerciseBlock, loggedSetCount, withExerciseKeys } from './sessionModel'

export interface EditTarget {
  id: string
  times: SessionTimes
  blocks: ExerciseBlock[]
}

export const PastSession = ({
  edit,
  back,
  notice,
  onSaved,
}: {
  edit?: EditTarget
  back?: string
  notice?: ComponentChildren
  onSaved?: () => void
}) => {
  const queryClient = useQueryClient()
  const { route } = useLocation()
  const storage = useAccountStorage()
  const [initial] = useState(() => (edit ? undefined : readLogDraft(storage)))
  const [times, setTimes] = useState<SessionTimes>(() => edit?.times ?? initial ?? defaultTimes(new Date()))
  const [initialBlocks] = useState<ExerciseBlock[]>(() => edit?.blocks ?? initial?.blocks ?? [])
  const [blocks, setBlocks] = useState(initialBlocks)
  useHeldPage(blocks !== initialBlocks)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | undefined>()

  useEffect(() => {
    if (!edit) writeLogDraft({ ...times, blocks }, storage)
  }, [edit, times, blocks, storage])

  const timeField = (key: keyof SessionTimes, label: string, type: string) => (
    <label class="strength-time-field">
      <span class="strength-field-label">{label}</span>
      <input
        type={type}
        inputMode={key === 'minutes' ? 'numeric' : undefined}
        value={times[key]}
        onInput={(e) => setTimes((t) => ({ ...t, [key]: (e.target as HTMLInputElement).value }))}
      />
    </label>
  )

  const save = async () => {
    const interval = sessionInterval(times)
    if (!interval) {
      setError('Enter a date, a start time and the minutes the session took.')
      return
    }
    setSaving(true)
    setError(undefined)
    try {
      const data = { sets: withExerciseKeys(blocks) }
      let id = edit?.id
      if (id) {
        await updateActivity(id, { ...interval, data })
      } else {
        const response = await addActivity({ activity_type: STRENGTH_TYPE, data, ...interval })
        id = response.data?.id
        if (!response.success || !id) throw new Error(response.error ?? 'not saved')
        clearLogDraft(storage)
      }
      onSaved?.()
      await invalidateStrengthQueries(queryClient)
      route(back ?? detailUrl(id))
    } catch {
      setError('The session could not be saved. Your entries are kept here; try again.')
      setSaving(false)
    }
  }

  const canSave = !saving && (edit !== undefined || loggedSetCount(blocks) > 0)

  return (
    <div class="page page--narrow strength-page">
      <header class="strength-sticky-header">
        <h1>{edit ? 'Edit session' : 'Log a past session'}</h1>
        <div class="strength-row-actions">
          {back && (
            <a class="btn-secondary" href={back}>
              Cancel
            </a>
          )}
          <button type="button" class="btn-primary" onClick={() => void save()} disabled={!canSave}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </header>
      {error && <p class="strength-error">{error}</p>}
      {notice}
      <div class="strength-card strength-times">
        {timeField('date', 'Date', 'date')}
        {timeField('time', 'Start time', 'time')}
        {timeField('minutes', 'Minutes', 'text')}
      </div>
      <BlocksEditor blocks={blocks} onChange={(fn) => setBlocks(fn)} sessionId={edit?.id} />
    </div>
  )
}
