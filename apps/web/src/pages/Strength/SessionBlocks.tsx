import { useState } from 'preact/hooks'

import { unitLabel, unitToKg, type WeightUnit } from '../../utils/weightUnit'
import { ExerciseBlockCard } from './ExerciseBlockCard'
import { ExercisePicker } from './ExercisePicker'
import { parseNumber } from './formModel'
import { useExerciseMuscles, useStrengthPrefs } from './queries'
import {
  addBlock,
  appendSets,
  deleteSet,
  type ExerciseBlock,
  expandQuickEntry,
  isTimedBlock,
  moveBlock,
  removeBlock,
  supersetBlockIds,
  updateSet,
} from './sessionModel'

const MAX_QUICK_SETS = 50

const QuickEntry = ({
  blockId,
  weightUnit,
  onAdd,
}: {
  blockId: string
  weightUnit: WeightUnit
  onAdd: (count: number, reps?: number, weight?: number) => void
}) => {
  const [sets, setSets] = useState('3')
  const [reps, setReps] = useState('')
  const [weight, setWeight] = useState('')
  const count = parseNumber(sets) ?? 0
  const countValid = Number.isInteger(count) && count > 0 && count <= MAX_QUICK_SETS
  const valid = countValid && parseNumber(reps) !== undefined
  const field = (id: string, label: string, value: string, set: (v: string) => void, decimal = false) => (
    <label class="strength-quick-field" for={`${blockId}-${id}`}>
      <span class="strength-field-label">{label}</span>
      <input
        id={`${blockId}-${id}`}
        type="text"
        inputMode={decimal ? 'decimal' : 'numeric'}
        autocomplete="off"
        value={value}
        onInput={(e) => set((e.target as HTMLInputElement).value)}
      />
    </label>
  )
  return (
    <form
      class="strength-quick-entry"
      onSubmit={(e) => {
        e.preventDefault()
        if (!valid) return
        const typed = parseNumber(weight)
        onAdd(count, parseNumber(reps), typed === undefined ? undefined : unitToKg(typed, weightUnit))
        setReps('')
      }}
    >
      <div class="strength-quick-row">
        {field('sets', 'Sets', sets, setSets)}
        <span class="strength-quick-sep" aria-hidden="true">
          ×
        </span>
        {field('reps', 'Reps', reps, setReps)}
        <span class="strength-quick-sep" aria-hidden="true">
          at
        </span>
        {field('weight', `Weight (${unitLabel(weightUnit)})`, weight, setWeight, true)}
      </div>
      <button type="submit" class="btn-secondary strength-wide-btn" disabled={!valid}>
        {countValid ? `Add ${count} ${count === 1 ? 'set' : 'sets'}` : 'Add sets'}
      </button>
      <p class="strength-muted strength-hint">The sets become rows you can edit one by one.</p>
    </form>
  )
}

const PastBlock = ({
  block,
  blocks,
  superset,
  weightStep,
  weightUnit,
  onChange,
}: {
  block: ExerciseBlock
  blocks: ExerciseBlock[]
  superset: boolean
  weightStep: number
  weightUnit: WeightUnit
  onChange: (fn: (blocks: ExerciseBlock[]) => ExerciseBlock[]) => void
}) => {
  const muscles = useExerciseMuscles(block.exercise)
  return (
    <ExerciseBlockCard
      block={block}
      position={blocks.findIndex((b) => b.id === block.id)}
      count={blocks.length}
      muscles={muscles}
      superset={superset}
      timed={isTimedBlock(block)}
      weightStep={weightStep}
      weightUnit={weightUnit}
      onUpdateSet={(i, set) => onChange((bs) => updateSet(bs, block.id, i, set))}
      onDeleteSet={(i) => onChange((bs) => deleteSet(bs, block.id, i))}
      onRemove={() => onChange((bs) => removeBlock(bs, block.id))}
      onMove={(delta) => onChange((bs) => moveBlock(bs, block.id, delta))}
    >
      <QuickEntry
        blockId={block.id}
        weightUnit={weightUnit}
        onAdd={(count, reps, weight) =>
          onChange((bs) => appendSets(bs, block.id, expandQuickEntry(count, reps, weight)))
        }
      />
    </ExerciseBlockCard>
  )
}

type BlocksUpdate = (fn: (blocks: ExerciseBlock[]) => ExerciseBlock[]) => void

export const BlocksEditor = ({
  blocks,
  onChange,
  sessionId,
}: {
  blocks: ExerciseBlock[]
  onChange: BlocksUpdate
  sessionId?: string
}) => {
  const [picking, setPicking] = useState(false)
  const { weight_step, weight_unit } = useStrengthPrefs()
  const supersets = supersetBlockIds(blocks)
  return (
    <>
      {blocks.map((block) => (
        <PastBlock
          key={block.id}
          block={block}
          blocks={blocks}
          superset={supersets.has(block.id)}
          weightStep={weight_step}
          weightUnit={weight_unit}
          onChange={onChange}
        />
      ))}
      <button type="button" class="btn-secondary strength-wide-btn" onClick={() => setPicking(true)}>
        + Add exercise
      </button>
      {picking && (
        <ExercisePicker
          sessionId={sessionId}
          onClose={() => setPicking(false)}
          onPick={(exercise, key) => {
            setPicking(false)
            onChange((bs) => addBlock(bs, exercise, key))
          }}
        />
      )}
    </>
  )
}
