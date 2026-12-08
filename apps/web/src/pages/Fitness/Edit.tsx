import type { Scorecard, ScorecardArea, ScorecardDefinition } from '@aurboda/api-spec'

import { useState } from 'preact/hooks'

import { ConfirmButton } from '../../components/ConfirmButton'
import { UndoBar } from '../../components/UndoBar'
import {
  addArea,
  definitionOf,
  exerciseKeysOf,
  moveArea,
  moveTest,
  removeArea,
  removeTest,
  renameArea,
  renameScorecard,
  type SummaryNames,
  testSummary,
  unitsOf,
} from './editModel'
import {
  useExerciseNames,
  useMetricName,
  useScorecard,
  useScorecardTemplates,
  useSetScorecard,
} from './queries'
import './style.scss'

export const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : 'Something went wrong. Please try again.'

export const NoScorecardYet = () => (
  <p>
    You have no scorecard yet. <a href="/fitness">Go to Fitness</a>
  </p>
)

const NameInput = ({
  disabled,
  label,
  maxLength,
  onSave,
  value,
}: {
  disabled: boolean
  label: string
  maxLength: number
  onSave: (name: string) => void
  value: string
}) => {
  const [text, setText] = useState(value)
  const [last, setLast] = useState(value)
  if (value !== last) {
    setLast(value)
    setText(value)
  }
  const commit = () => {
    const name = text.trim()
    if (name === '' || name === value) {
      setText(value)
      return
    }
    onSave(name)
  }
  return (
    <input
      type="text"
      class="fitness-input fitness-name-input"
      aria-label={label}
      maxLength={maxLength}
      value={text}
      disabled={disabled}
      onInput={(e) => setText((e.target as HTMLInputElement).value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        }
      }}
    />
  )
}

type Apply = (next: ScorecardDefinition, at: string, undoMessage?: string, onSaved?: () => void) => void

const MoveButtons = ({
  disabled,
  index,
  count,
  name,
  onMove,
}: {
  count: number
  disabled: boolean
  index: number
  name: string
  onMove: (delta: -1 | 1) => void
}) => (
  <>
    <button
      type="button"
      class="btn-secondary fitness-icon-btn"
      aria-label={`Move ${name} up`}
      disabled={disabled || index === 0}
      onClick={() => onMove(-1)}
    >
      ↑
    </button>
    <button
      type="button"
      class="btn-secondary fitness-icon-btn"
      aria-label={`Move ${name} down`}
      disabled={disabled || index === count - 1}
      onClick={() => onMove(1)}
    >
      ↓
    </button>
  </>
)

const testsWord = (n: number): string => `${n} ${n === 1 ? 'test' : 'tests'}`

const AreaCard = ({
  apply,
  area,
  count,
  definition,
  error,
  index,
  names,
  pending,
  units,
}: {
  apply: Apply
  area: ScorecardArea
  count: number
  definition: ScorecardDefinition
  error: string | null
  index: number
  names: SummaryNames
  pending: boolean
  units: Record<string, string>
}) => {
  const at = `area:${area.id}`
  const remove = () => apply(removeArea(definition, area.id), at, 'Area removed.')
  return (
    <section class="fitness-card fitness-edit-area">
      <div class="fitness-edit-head">
        <NameInput
          label="Area name"
          value={area.name}
          maxLength={60}
          disabled={pending}
          onSave={(name) => apply(renameArea(definition, area.id, name), at)}
        />
        <div class="fitness-edit-buttons">
          <MoveButtons
            name={area.name}
            index={index}
            count={count}
            disabled={pending}
            onMove={(delta) => apply(moveArea(definition, area.id, delta), at)}
          />
        </div>
      </div>
      {area.rows.length > 0 && (
        <ul class="fitness-edit-tests">
          {area.rows.map((row, i) => (
            <li key={row.id} class="fitness-edit-test">
              <div class="fitness-edit-test-text">
                <a href={`/fitness/test/${encodeURIComponent(row.id)}`}>{row.name}</a>
                <p class="fitness-muted">{testSummary(row, { ...names, unit: units[row.id] })}</p>
              </div>
              <div class="fitness-edit-buttons">
                <MoveButtons
                  name={row.name}
                  index={i}
                  count={area.rows.length}
                  disabled={pending}
                  onMove={(delta) => apply(moveTest(definition, row.id, delta), at)}
                />
                <button
                  type="button"
                  class="btn-secondary fitness-icon-btn"
                  aria-label={`Remove ${row.name}`}
                  disabled={pending}
                  onClick={() => apply(removeTest(definition, row.id), at, 'Test removed.')}
                >
                  ×
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {error && <p class="error">{error}</p>}
      <div class="fitness-edit-foot">
        <a class="btn-secondary" href={`/fitness/test/new?area=${encodeURIComponent(area.id)}`}>
          Add a test
        </a>
        {area.rows.length > 0 ? (
          <ConfirmButton
            label="Remove area"
            buttonClass="btn-secondary"
            confirmMessage={`Remove ${area.name} and its ${testsWord(area.rows.length)}?`}
            isPending={pending}
            pendingLabel="Removing…"
            disabled={pending}
            onConfirm={remove}
          />
        ) : (
          <button type="button" class="btn-secondary" disabled={pending} onClick={remove}>
            Remove area
          </button>
        )}
      </div>
    </section>
  )
}

const AddArea = ({
  apply,
  definition,
  error,
  pending,
}: {
  apply: Apply
  definition: ScorecardDefinition
  error: string | null
  pending: boolean
}) => {
  const [name, setName] = useState('')
  const add = () => {
    if (name.trim() === '') return
    apply(addArea(definition, name.trim()), 'add-area', undefined, () => setName(''))
  }
  return (
    <section class="fitness-card fitness-edit-add">
      <h2>Add an area</h2>
      <div class="fitness-edit-add-row">
        <input
          type="text"
          class="fitness-input"
          aria-label="New area name"
          placeholder="Area name"
          maxLength={60}
          value={name}
          disabled={pending}
          onInput={(e) => setName((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              add()
            }
          }}
        />
        <button type="button" class="btn-primary" disabled={pending || name.trim() === ''} onClick={add}>
          Add area
        </button>
      </div>
      {error && <p class="error">{error}</p>}
    </section>
  )
}

const Templates = ({
  apply,
  errorFor,
  pending,
  version,
}: {
  apply: Apply
  errorFor: (at: string) => string | null
  pending: boolean
  version: string
}) => {
  const templates = useScorecardTemplates()
  return (
    <details class="fitness-card fitness-edit-templates">
      <summary>Start over from a template</summary>
      {templates.isLoading && <p class="loading">Loading...</p>}
      {templates.isError && <p class="error">Failed to load the scorecard templates</p>}
      {templates.data?.map((t) => (
        <div key={t.id} class="fitness-edit-template">
          <strong>{t.name}</strong>
          <p class="fitness-muted">{t.description}</p>
          <ConfirmButton
            key={`${t.id}-${version}`}
            label="Replace my scorecard"
            confirmMessage={`Replace your scorecard with ${t.name}? Your tests and levels are replaced.`}
            buttonClass="btn-secondary"
            isPending={pending}
            pendingLabel="Replacing…"
            disabled={pending}
            onConfirm={() =>
              apply({ areas: t.areas, name: t.name }, `template:${t.id}`, 'Scorecard replaced.')
            }
          />
          {errorFor(`template:${t.id}`) && <p class="error">{errorFor(`template:${t.id}`)}</p>}
        </div>
      ))}
    </details>
  )
}

const Editor = ({ scorecard }: { scorecard: Scorecard }) => {
  const save = useSetScorecard()
  const [failure, setFailure] = useState<{ at: string; message: string } | null>(null)
  const [undo, setUndo] = useState<{ message: string; previous: ScorecardDefinition } | null>(null)
  const definition = definitionOf(scorecard)
  const exerciseNames = useExerciseNames(exerciseKeysOf(definition))
  const metricName = useMetricName()
  const units = unitsOf(scorecard)
  const pending = save.isPending

  const apply: Apply = (next, at, undoMessage, onSaved) => {
    setFailure(null)
    save.mutate(next, {
      onError: (error) => setFailure({ at, message: errorText(error) }),
      onSuccess: () => {
        setUndo(undoMessage ? { message: undoMessage, previous: definition } : null)
        onSaved?.()
      },
    })
  }
  const errorFor = (at: string): string | null => (failure?.at === at ? failure.message : null)

  return (
    <>
      {undo && (
        <UndoBar
          key={undo.message + scorecard.updated_at}
          message={undo.message}
          onUndo={() => save.mutateAsync(undo.previous)}
          onClose={() => setUndo(null)}
        />
      )}
      <section class="fitness-card fitness-edit-name">
        <label class="fitness-field">
          <span class="fitness-label">Name</span>
          <NameInput
            label="Scorecard name"
            value={scorecard.name}
            maxLength={80}
            disabled={pending}
            onSave={(name) => apply(renameScorecard(definition, name), 'name')}
          />
        </label>
        {errorFor('name') && <p class="error">{errorFor('name')}</p>}
      </section>
      {definition.areas.map((area, i) => (
        <AreaCard
          key={area.id}
          apply={apply}
          area={area}
          count={definition.areas.length}
          definition={definition}
          error={errorFor(`area:${area.id}`)}
          index={i}
          names={{ exerciseNames, metricName }}
          pending={pending}
          units={units}
        />
      ))}
      <AddArea apply={apply} definition={definition} error={errorFor('add-area')} pending={pending} />
      <Templates apply={apply} errorFor={errorFor} pending={pending} version={scorecard.updated_at} />
    </>
  )
}

/** The scorecard's structure: its name, its areas and their tests, each change saved at once. */
export function FitnessEdit() {
  const query = useScorecard()
  return (
    <div class="page page--narrow fitness-page">
      <p class="fitness-back">
        <a href="/fitness">← Fitness</a>
      </p>
      <h1>Edit scorecard</h1>
      {query.isLoading && <p class="loading">Loading...</p>}
      {query.isError && <p class="error">Failed to load the fitness scorecard</p>}
      {query.data &&
        (query.data.scorecard ? <Editor scorecard={query.data.scorecard} /> : <NoScorecardYet />)}
    </div>
  )
}
