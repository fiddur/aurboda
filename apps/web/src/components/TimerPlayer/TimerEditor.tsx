import type { TimerSound, TimerSoundName } from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { useState } from 'preact/hooks'

import {
  everyChoices,
  everyLabel,
  type TimerDraft,
  timerFromDraft,
} from '../../pages/ActivityTypeMeta/timerEditor'
import { previewTimerSound } from './runner'
import { SOUND_OPTIONS } from './timerLabels'
import './style.scss'

const STRIKES = [1, 2, 3, 4, 5]

const PlayIcon = () => (
  <svg width="14" height="14" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
    <path d="M2 1l7 4-7 4z" />
  </svg>
)

/** A sound, how often it is struck, and a button that plays it. */
export const SoundPicker = ({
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

/**
 * The editor of a timer with sounds. `withLength` false leaves out Length and At the length, for a hold
 * timer, whose goal comes from the set; `children` go with Save and Cancel.
 */
export const TimerEditor = ({
  initial,
  saving,
  error,
  onSave,
  onCancel,
  withLength = true,
  children,
}: {
  initial: TimerDraft
  saving: boolean
  error: string
  onSave: (draft: TimerDraft) => void
  onCancel: () => void
  withLength?: boolean
  children?: ComponentChildren
}) => {
  const [draft, setDraft] = useState(initial)
  const set = (patch: Partial<TimerDraft>) => setDraft((prev) => ({ ...prev, ...patch }))
  const checked = timerFromDraft(draft)
  const problem = 'error' in checked ? checked.error : ''

  const submit = () => {
    if (!problem && !saving) onSave(draft)
  }

  // Not a <form>: Time it puts the editor inside a strength set's form, and forms cannot nest. Enter in a
  // text or number field saves here instead, and must not reach (and log) the set's form.
  return (
    <div
      class="timer-editor"
      role="group"
      aria-label="Timer"
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return
        if (e.target.type === 'checkbox') return
        e.preventDefault()
        submit()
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
      {withLength && (
        <>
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
        </>
      )}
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
        <button type="button" class="btn-primary" disabled={Boolean(problem) || saving} onClick={submit}>
          {saving ? 'Saving…' : 'Save timer'}
        </button>
        <button type="button" class="btn-secondary" onClick={onCancel}>
          Cancel
        </button>
        {children}
      </div>
    </div>
  )
}
