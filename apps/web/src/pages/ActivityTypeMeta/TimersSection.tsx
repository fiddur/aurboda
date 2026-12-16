import {
  TIMER_MAX_PER_TYPE,
  type TimerInput,
  type TimerSound,
  type TimerSoundName,
  timerSummary,
} from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { ConfirmButton } from '../../components/ConfirmButton'
import { RUNNING_QUERY_KEY } from '../../components/RunningActivities/runningModel'
import { previewTimerSound, timerRunner } from '../../components/TimerPlayer/runner'
import { SOUND_OPTIONS, resumableTimer } from '../../components/TimerPlayer/timerLabels'
import { ActiveTimerPlayer } from '../../components/TimerPlayer/TimerPlayer'
import {
  type ActivityTypeDefinition,
  apiErrorMessage,
  fetchRunningActivities,
  updateActivityTypeDefinition,
} from '../../state/api'
import {
  canAddTimer,
  draftFromTimer,
  everyChoices,
  everyLabel,
  newTimerDraft,
  type TimerDraft,
  timerFromDraft,
  timersWith,
  timersWithout,
} from './timerEditor'

const STRIKES = [1, 2, 3, 4, 5]

const PlayIcon = () => (
  <svg width="14" height="14" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
    <path d="M2 1l7 4-7 4z" />
  </svg>
)

/** A sound, how often it is struck, and a button that plays it. */
const SoundPicker = ({
  id,
  label,
  value,
  allowNone,
  onChange,
}: {
  id: string
  label: string
  value: TimerSound | null
  allowNone: boolean
  onChange: (sound: TimerSound | null) => void
}) => (
  <span class="timer-editor-sound">
    <select
      id={id}
      value={value?.sound ?? ''}
      onChange={(e) => {
        const sound = (e.target as HTMLSelectElement).value as TimerSoundName | ''
        onChange(sound ? { sound, strikes: value?.strikes ?? 1 } : null)
      }}
    >
      {allowNone && <option value="">None</option>}
      {SOUND_OPTIONS.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
    <select
      aria-label={`${label}: strikes`}
      value={String(value?.strikes ?? 1)}
      disabled={!value}
      onChange={(e) =>
        value && onChange({ ...value, strikes: Number((e.target as HTMLSelectElement).value) })
      }
    >
      {STRIKES.map((n) => (
        <option key={n} value={String(n)}>
          ×{n}
        </option>
      ))}
    </select>
    <button
      type="button"
      class="btn-secondary timer-editor-play"
      aria-label={`Play the ${label.toLowerCase()}`}
      title="Play"
      disabled={!value}
      onClick={() => value && previewTimerSound(value)}
    >
      <PlayIcon />
    </button>
  </span>
)

const numberValue = (e: Event): number => {
  const raw = (e.target as HTMLInputElement).value
  return raw === '' ? 0 : Number(raw)
}

const TimerEditor = ({
  initial,
  saving,
  error,
  onSave,
  onCancel,
}: {
  initial: TimerDraft
  saving: boolean
  error: string
  onSave: (draft: TimerDraft) => void
  onCancel: () => void
}) => {
  const [draft, setDraft] = useState(initial)
  const set = (patch: Partial<TimerDraft>) => setDraft((prev) => ({ ...prev, ...patch }))
  const checked = timerFromDraft(draft)
  const problem = 'error' in checked ? checked.error : ''

  return (
    <form
      class="timer-editor"
      onSubmit={(e) => {
        e.preventDefault()
        if (!problem) onSave(draft)
      }}
    >
      <label class="timer-editor-row" for="timer-name">
        <span>Name</span>
        <input
          id="timer-name"
          type="text"
          maxLength={80}
          placeholder="Optional, e.g. Morning sit"
          value={draft.name}
          onInput={(e) => set({ name: (e.target as HTMLInputElement).value })}
        />
      </label>
      <div class="timer-editor-row">
        <label for="timer-count-in">Count-in</label>
        <span class="timer-editor-controls">
          <input
            id="timer-count-in"
            type="number"
            min={0}
            max={300}
            step={1}
            value={draft.count_in_s}
            onInput={(e) => set({ count_in_s: numberValue(e) })}
          />{' '}
          s
          <label class="timer-editor-check">
            <input
              type="checkbox"
              checked={draft.count_in_ticks}
              onChange={() => set({ count_in_ticks: !draft.count_in_ticks })}
            />
            tick the last 3 s
          </label>
        </span>
      </div>
      <div class="timer-editor-row">
        <label for="timer-start-sound">Start sound</label>
        <SoundPicker
          id="timer-start-sound"
          label="Start sound"
          value={draft.start_sound}
          allowNone
          onChange={(start_sound) => set({ start_sound })}
        />
      </div>
      <div class="timer-editor-row">
        <label for="timer-every">Interval bell</label>
        <span class="timer-editor-controls">
          <select
            id="timer-every"
            value={String(draft.every_s)}
            onChange={(e) => set({ every_s: Number((e.target as HTMLSelectElement).value) })}
          >
            <option value="0">None</option>
            {everyChoices(draft.every_s).map((s) => (
              <option key={s} value={String(s)}>
                {everyLabel(s)}
              </option>
            ))}
          </select>
          {draft.every_s > 0 && (
            <SoundPicker
              id="timer-every-sound"
              label="Interval sound"
              value={draft.every_sound}
              allowNone={false}
              onChange={(every_sound) => every_sound && set({ every_sound })}
            />
          )}
        </span>
      </div>
      {draft.other_bells.length > 0 && (
        <p class="timer-editor-hint">
          {draft.other_bells.length === 1 ? 'One more bell' : `${draft.other_bells.length} more bells`}, set
          through the API, are kept.
        </p>
      )}
      <div class="timer-editor-row">
        <label for="timer-length-min">Length</label>
        <span class="timer-editor-controls">
          <input
            id="timer-length-min"
            type="number"
            min={0}
            max={1440}
            step={1}
            aria-label="Minutes"
            value={draft.length_min}
            onInput={(e) => set({ length_min: numberValue(e) })}
          />{' '}
          min{' '}
          <input
            type="number"
            min={0}
            max={59}
            step={5}
            aria-label="Seconds"
            value={draft.length_sec}
            onInput={(e) => set({ length_sec: numberValue(e) })}
          />{' '}
          s
        </span>
      </div>
      <div class="timer-editor-row">
        <label for="timer-at-length">At the length</label>
        <select
          id="timer-at-length"
          value={draft.at_length}
          onChange={(e) =>
            set({ at_length: (e.target as HTMLSelectElement).value as TimerDraft['at_length'] })
          }
        >
          <option value="stop">Stop and log</option>
          <option value="keep_going">Keep counting</option>
        </select>
      </div>
      <div class="timer-editor-row">
        <label for="timer-end-sound">End sound</label>
        <SoundPicker
          id="timer-end-sound"
          label="End sound"
          value={draft.end_sound}
          allowNone
          onChange={(end_sound) => set({ end_sound })}
        />
      </div>
      <label class="timer-editor-check">
        <input type="checkbox" checked={draft.vibrate} onChange={() => set({ vibrate: !draft.vibrate })} />
        Vibrate with each sound, where the device can
      </label>
      {(problem || error) && (
        <p class="error" role="alert">
          {problem || error}
        </p>
      )}
      <div class="timer-editor-actions">
        <button type="submit" class="btn-primary" disabled={Boolean(problem) || saving}>
          {saving ? 'Saving…' : 'Save timer'}
        </button>
        <button type="button" class="btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}

type Editing = { draft: TimerDraft; key: string } | undefined

/** The type's timers with sounds: start one, add, edit or delete them, and the live player while one runs. */
export function TimersSection({ name, typeDef }: { name: string; typeDef: ActivityTypeDefinition }) {
  const queryClient = useQueryClient()
  const timers = typeDef.timers ?? []
  const [editing, setEditing] = useState<Editing>()
  const [error, setError] = useState('')
  const run = timerRunner.run.value
  const { data: running = [] } = useQuery({
    queryFn: fetchRunningActivities,
    queryKey: [...RUNNING_QUERY_KEY],
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
  const paused = running
    .filter((a) => a.activity_type === name)
    .flatMap((a) => {
      const timer = resumableTimer(a, [typeDef], run?.activity_id)
      return timer && a.id ? [{ id: a.id, start: a.start_time, timer }] : []
    })[0]

  const save = useMutation<unknown, Error, TimerInput[]>({
    mutationFn: (next) => updateActivityTypeDefinition(name, { timers: next }),
    onError: (err) => setError(apiErrorMessage(err, 'Could not save the timers')),
    onSuccess: () => {
      setEditing(undefined)
      setError('')
      void queryClient.invalidateQueries({ queryKey: ['activityTypeDefinitions'] })
    },
  })

  const saveDraft = (draft: TimerDraft) => {
    const checked = timerFromDraft(draft)
    if ('timer' in checked) save.mutate(timersWith(timers, checked.timer))
  }

  return (
    <section class="activity-type-meta-section timers-section">
      <h2>Timers</h2>
      {run?.activity_type === name && <ActiveTimerPlayer label={run.timer.name ?? timerSummary(run.timer)} />}
      {!run && paused && (
        <p class="timers-paused">
          A timer of this type is running with its sounds paused.{' '}
          <button
            type="button"
            class="btn-secondary"
            onClick={() =>
              timerRunner.resume({
                activity_id: paused.id,
                activity_type: name,
                start_time: paused.start,
                timer: paused.timer,
              })
            }
          >
            Resume sounds
          </button>
        </p>
      )}
      {timers.length === 0 && !editing && (
        <p class="activity-type-meta-merge-desc">
          A timer plays a count-in, a start sound, interval bells and an end sound, and logs the activity from
          the start sound. Add one to start it here, from the Add page or from the Activity timers card.
        </p>
      )}
      {timers.length > 0 && (
        <ul class="timers-list">
          {timers.map((timer) => (
            <li key={timer.id}>
              <span class="timers-list-label">{timerSummary(timer)}</span>
              <span class="timers-list-actions">
                <button
                  type="button"
                  class="btn-primary"
                  disabled={run !== null}
                  onClick={() => timerRunner.start({ activity_type: name, timer })}
                >
                  Start
                </button>
                <button
                  type="button"
                  class="btn-secondary"
                  onClick={() => setEditing({ draft: draftFromTimer(timer), key: timer.id })}
                >
                  Edit
                </button>
                <ConfirmButton
                  label="Delete"
                  confirmMessage={`Delete the timer "${timerSummary(timer)}"?`}
                  onConfirm={() => save.mutate(timersWithout(timers, timer.id))}
                  isPending={save.isPending && editing === undefined}
                  pendingLabel="Deleting…"
                  buttonClass="btn-secondary"
                  disabled={save.isPending}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <TimerEditor
          key={editing.key}
          initial={editing.draft}
          saving={save.isPending}
          error={error}
          onSave={saveDraft}
          onCancel={() => {
            setEditing(undefined)
            setError('')
          }}
        />
      ) : (
        <>
          {error && <p class="error">{error}</p>}
          {canAddTimer(timers) ? (
            <button
              type="button"
              class="btn-secondary"
              onClick={() => setEditing({ draft: newTimerDraft(), key: 'new' })}
            >
              + Add a timer
            </button>
          ) : (
            <p class="activity-type-meta-merge-desc">A type holds at most {TIMER_MAX_PER_TYPE} timers.</p>
          )}
        </>
      )}
    </section>
  )
}
