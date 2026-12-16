import { useState } from 'preact/hooks'

import type { WeightUnit } from '../../utils/weightUnit'
import type { SetPrefill, SetRow } from './sessionModel'

import { TimeIt } from '../../components/HoldTimer/TimeIt'
import { fieldsFromSet, hasMeasure, SET_TYPES, type SetFields, setFromFields, weightSteps } from './formModel'
import { Stepper } from './Stepper'

const hasExtras = (f: SetFields): boolean =>
  [f.set_type, f.rpe, f.rir, f.distance, f.note].some((v) => v !== '' && v !== 'normal')

/** Time it on a timed set of a live session: the exercise, the planned time and the last hold. */
export interface SetTimeIt {
  exercise: string
  last?: number
  planned?: unknown
}

interface SetFormProps {
  idPrefix: string
  initial: SetRow | SetPrefill
  timed: boolean
  timeIt?: SetTimeIt
  submitLabel: string
  weightStep: number
  weightUnit: WeightUnit
  onWeightStepChange?: (step: number) => void
  onSubmit: (set: SetRow) => void
  onCancel?: () => void
  onDelete?: () => void
}

/** The form's fields hold the weight in the unit, so a change of unit starts the form over from `initial`. */
export const SetForm = (props: SetFormProps) => <UnitSetForm key={props.weightUnit} {...props} />

const UnitSetForm = ({
  idPrefix,
  initial,
  timed,
  timeIt,
  submitLabel,
  weightStep,
  weightUnit,
  onWeightStepChange,
  onSubmit,
  onCancel,
  onDelete,
}: SetFormProps) => {
  const [fields, setFields] = useState<SetFields>(() => fieldsFromSet(initial, weightUnit))
  const [open, setOpen] = useState(() => hasExtras(fieldsFromSet(initial)))
  const [confirmDelete, setConfirmDelete] = useState(false)
  const set = (key: keyof SetFields) => (value: string) => setFields((f) => ({ ...f, [key]: value }))
  const input = (key: keyof SetFields) => (e: Event) => set(key)((e.target as HTMLInputElement).value)

  const submit = (e: Event) => {
    e.preventDefault()
    if (hasMeasure(fields)) onSubmit(setFromFields(fields, weightUnit, initial))
  }

  return (
    <form class="strength-set-form" onSubmit={submit}>
      <div class="strength-set-form-main">
        <Stepper
          id={`${idPrefix}-weight`}
          label={`Weight (${weightUnit})`}
          value={fields.weight}
          step={weightStep}
          decimal
          onChange={set('weight')}
        />
        {timed ? (
          <Stepper
            id={`${idPrefix}-time`}
            label="Seconds"
            value={fields.time}
            step={5}
            onChange={set('time')}
          />
        ) : (
          <Stepper id={`${idPrefix}-reps`} label="Reps" value={fields.reps} step={1} onChange={set('reps')} />
        )}
      </div>
      {timed && timeIt && (
        <TimeIt
          exercise={timeIt.exercise}
          planned={timeIt.planned}
          last={timeIt.last}
          typed={fields.time}
          keepAwake={false}
          onHeld={(seconds) => set('time')(String(seconds))}
        />
      )}
      {onWeightStepChange && (
        <label class="strength-step-choice">
          <span>Weight step</span>
          <select
            value={String(weightStep)}
            onChange={(e) => onWeightStepChange(Number((e.target as HTMLSelectElement).value))}
          >
            {weightSteps(weightUnit).map((s) => (
              <option key={s} value={String(s)}>
                {s} {weightUnit}
              </option>
            ))}
          </select>
        </label>
      )}
      <details
        class="strength-set-extras"
        open={open}
        onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
      >
        <summary>Warmup, drop set, RPE or a note</summary>
        <div class="strength-set-extras-grid">
          <label>
            <span class="strength-field-label">Set type</span>
            <select value={fields.set_type} onChange={input('set_type')}>
              <option value="">—</option>
              {SET_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span class="strength-field-label">RPE</span>
            <input type="text" inputMode="decimal" value={fields.rpe} onInput={input('rpe')} />
          </label>
          <label>
            <span class="strength-field-label">RIR</span>
            <input type="text" inputMode="numeric" value={fields.rir} onInput={input('rir')} />
          </label>
          {timed ? (
            <label>
              <span class="strength-field-label">Reps</span>
              <input type="text" inputMode="numeric" value={fields.reps} onInput={input('reps')} />
            </label>
          ) : (
            <label>
              <span class="strength-field-label">Time (s)</span>
              <input type="text" inputMode="numeric" value={fields.time} onInput={input('time')} />
            </label>
          )}
          <label>
            <span class="strength-field-label">Distance (m)</span>
            <input type="text" inputMode="decimal" value={fields.distance} onInput={input('distance')} />
          </label>
          <label class="strength-set-note">
            <span class="strength-field-label">Note</span>
            <input type="text" value={fields.note} onInput={input('note')} />
          </label>
        </div>
      </details>
      <button type="submit" class="btn-primary strength-wide-btn" disabled={!hasMeasure(fields)}>
        {submitLabel}
      </button>
      {(onCancel || onDelete) && (
        <div class="strength-row-actions">
          {onCancel && (
            <button type="button" class="btn-secondary" onClick={onCancel}>
              Cancel
            </button>
          )}
          {onDelete &&
            (confirmDelete ? (
              <>
                <button type="button" class="btn-danger" onClick={onDelete}>
                  Delete this set
                </button>
                <button type="button" class="btn-secondary" onClick={() => setConfirmDelete(false)}>
                  Keep it
                </button>
              </>
            ) : (
              <button type="button" class="btn-secondary" onClick={() => setConfirmDelete(true)}>
                Delete
              </button>
            ))}
        </div>
      )}
    </form>
  )
}
