import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useState } from 'preact/hooks'

import type { HoldResult } from '../../components/HoldTimer/holdRun'

import { holdGoal, holdTimerSummary, lastHoldOf } from '../../components/HoldTimer/holdModel'
import { HoldPlayer } from '../../components/HoldTimer/HoldPlayer'
import { HoldSoundsEditor } from '../../components/HoldTimer/HoldSoundsEditor'
import { useHoldTimer } from '../../components/HoldTimer/queries'
import { useHold } from '../../components/HoldTimer/useHold'
import {
  addActivity,
  apiErrorMessage,
  fetchActivityFieldValues,
  fetchExerciseCatalogEntry,
} from '../../state/api'
import { SETS_PATH, STRENGTH_TYPE } from './constants'
import { holdActivity, holdExerciseName, type HoldTarget, holdTarget } from './holdPageModel'
import { invalidateStrengthQueries, useExerciseContext } from './queries'
import { formatClock } from './restTimer'
import './style.css'

const FITNESS_PATH = '/fitness'

const useExerciseName = (target: HoldTarget): { loading: boolean; name: string | undefined } => {
  const key = target.exercise_key
  const values = useQuery({
    enabled: key !== undefined,
    queryFn: () => fetchActivityFieldValues(STRENGTH_TYPE, SETS_PATH),
    queryKey: ['activity-field-values', STRENGTH_TYPE, SETS_PATH],
    staleTime: 5 * 60 * 1000,
  })
  const entry = useQuery({
    enabled: key !== undefined,
    queryFn: () => fetchExerciseCatalogEntry(key ?? ''),
    queryKey: ['exercise-catalog-entry', key],
    staleTime: 60 * 60 * 1000,
  })
  const name = holdExerciseName(target, values.data?.values ?? [], entry.data?.name)
  return { loading: name === undefined && (values.isLoading || entry.isLoading), name }
}

const HoldTimerOf = ({ exercise, target }: { exercise: string; target: HoldTarget }) => {
  const queryClient = useQueryClient()
  const { route } = useLocation()
  const { own, timer } = useHoldTimer(exercise)
  const ctx = useExerciseContext(exercise, undefined, undefined)
  const { clear, hold, start } = useHold({ keepAwake: true })
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [unsaved, setUnsaved] = useState<HoldResult>()
  const goal = holdGoal({ last: lastHoldOf(ctx.lastTime?.items ?? []), planned: target.goal })

  const log = async (result: HoldResult) => {
    setSaving(true)
    setError('')
    try {
      const response = await addActivity(holdActivity(exercise, target.exercise_key, result))
      if (!response.success) throw new Error(response.error ?? 'The hold could not be saved')
      await Promise.all([
        invalidateStrengthQueries(queryClient),
        queryClient.invalidateQueries({ queryKey: ['scorecard'] }),
      ])
      route(FITNESS_PATH)
    } catch (err) {
      setUnsaved(result)
      setError(apiErrorMessage(err, 'The hold could not be saved'))
    } finally {
      setSaving(false)
    }
  }

  const editor = editing ? (
    <HoldSoundsEditor exercise={exercise} own={own} timer={timer} onClose={() => setEditing(false)} />
  ) : (
    <button type="button" class="btn-secondary hold-edit-sounds" onClick={() => setEditing(true)}>
      Edit sounds
    </button>
  )

  return (
    <>
      <p class="strength-muted">
        {goal !== null ? `Goal ${formatClock(goal)}` : 'No goal: it counts until you tap Done'} ·{' '}
        {holdTimerSummary(timer)}
        {own ? '' : ' (your default)'}
      </p>
      {unsaved ? (
        <section class="strength-card">
          <p>Held {formatClock(unsaved.held_s)}, not saved yet.</p>
          {error && <p class="strength-error">{error}</p>}
          <div class="strength-row-actions">
            <button type="button" class="btn-primary" disabled={saving} onClick={() => void log(unsaved)}>
              {saving ? 'Saving…' : 'Try again'}
            </button>
            <button
              type="button"
              class="btn-secondary"
              disabled={saving}
              onClick={() => {
                setUnsaved(undefined)
                setError('')
              }}
            >
              Discard
            </button>
          </div>
        </section>
      ) : hold ? (
        <HoldPlayer
          hold={hold}
          label={exercise}
          doneLabel={saving ? 'Saving…' : 'Done'}
          busy={saving}
          onDone={(result) => {
            clear()
            void log(result)
          }}
          onCancel={clear}
        >
          {editor}
        </HoldPlayer>
      ) : (
        <>
          <button
            type="button"
            class="btn-primary strength-wide-btn"
            disabled={saving}
            onClick={() => start(timer, goal)}
          >
            Start
          </button>
          {editor}
        </>
      )}
      {saving && !unsaved && <p class="strength-muted">Saving…</p>}
      <p class="strength-muted">
        Done logs a strength session with this one set, from the start sound to Done. Cancel logs nothing.
      </p>
      <a href={FITNESS_PATH}>← Fitness</a>
    </>
  )
}

/** One timed hold from the Fitness page, logged as a strength session of that one set. */
export function StrengthHold() {
  const { query } = useLocation()
  const target = holdTarget(query)
  const { loading, name } = useExerciseName(target)
  return (
    <div class="page page--narrow strength-page">
      <h1>{name ?? 'Hold'}</h1>
      {loading && <p class="loading">Loading...</p>}
      {!loading && !name && (
        <p class="strength-error">No exercise to time: open this page from a test on Fitness.</p>
      )}
      {name && <HoldTimerOf key={name} exercise={name} target={target} />}
    </div>
  )
}
