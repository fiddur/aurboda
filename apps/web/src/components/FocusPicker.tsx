import { useState } from 'preact/hooks'

import type { SaveStatus } from './SaveStatusIndicator'

import { requestErrorMessage } from '../state/api'
import { useHeldPage } from '../state/page-hold'
import {
  changesMenu,
  FOCUS_CHOICES,
  focusFromHidden,
  type FocusId,
  type FocusPatch,
  focusPatch,
  type MenuPages,
  samePages,
  toggleFocus,
} from './menu-focus'
import { type MenuSettings, type MenuSettingsPatch, useSaveMenuSettings } from './useMenuSettings'
import './FocusPicker.css'

export const FOCUS_QUESTION = 'What are you tracking?'

export interface FocusTailoring {
  selected: readonly FocusId[]
  status: SaveStatus
  canTailor: boolean
  toggle: (id: FocusId) => void
  tailor: () => void
}

interface Options {
  /** Asks without an answer filled in, and takes one that changes no page, such as Everything. */
  asking?: boolean
  /** Saved in the same request. */
  extra?: MenuSettingsPatch
  onSaved?: () => void
}

/** The picker's state, apart from what draws it: a save shows in the settings at once, and may take the picker away. */
export const useFocusTailoring = (
  { hidden, loaded, pinned }: Pick<MenuSettings, 'hidden' | 'loaded' | 'pinned'>,
  { asking = false, extra, onSaved }: Options = {},
): FocusTailoring => {
  const [draft, setDraft] = useState<readonly FocusId[] | null>(null)
  useHeldPage(draft !== null)
  const [status, setStatus] = useState<SaveStatus>({ status: 'idle' })
  const save = useSaveMenuSettings({
    onError: (err) =>
      setStatus({ error: requestErrorMessage(err, 'Could not save. Try again.'), status: 'error' }),
    onSaved: () => {
      setDraft(null)
      setStatus({ status: 'saved' })
      onSaved?.()
    },
  })

  // Until the settings are read again after a failed save, they still show the lists it sent.
  const [attempt, setAttempt] = useState<{ before: MenuPages; sent: FocusPatch } | null>(null)
  const current =
    status.status === 'error' && attempt && samePages(attempt, { hidden, pinned })
      ? attempt.before
      : { hidden, pinned }

  const selected = draft ?? (asking || !loaded ? [] : focusFromHidden(hidden))
  const patch = focusPatch(selected, current)
  const saving = status.status === 'saving'

  return {
    canTailor:
      loaded &&
      !saving &&
      selected.length > 0 &&
      (asking || status.status === 'error' || changesMenu(patch, hidden)),
    selected,
    status,
    tailor: () => {
      setDraft(selected)
      setStatus({ status: 'saving' })
      setAttempt({ before: current, sent: patch })
      save({ ...patch, ...extra })
    },
    toggle: (id) => setDraft(toggleFocus(selected, id)),
  }
}

export function FocusPicker({ focus, loaded }: { focus: FocusTailoring; loaded: boolean }) {
  const { status } = focus
  const saving = status.status === 'saving'
  return (
    <div class="focus-picker">
      <p class="focus-picker-hint">
        Pages you do not need leave the menu. Nothing is deleted, and you can change it any time.
      </p>
      <div class="focus-picker-chips" role="group" aria-label={FOCUS_QUESTION}>
        {FOCUS_CHOICES.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            class="focus-chip"
            aria-pressed={focus.selected.includes(id)}
            disabled={!loaded || saving}
            onClick={() => focus.toggle(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <button
        type="button"
        class="btn-primary focus-picker-save"
        aria-busy={saving}
        disabled={!focus.canTailor}
        onClick={focus.tailor}
      >
        {saving ? 'Saving...' : 'Tailor my menu'}
      </button>
      {status.status === 'error' && (
        <p class="focus-picker-error" role="alert">
          {status.error}
        </p>
      )}
    </div>
  )
}
