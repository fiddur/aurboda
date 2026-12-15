import {
  fitnessScoreMetrics,
  SCORECARD_REMIND_DAYS_MAX,
  type ScorecardDefinition,
  type ScorecardRecordMeasure,
  type ScorecardRow,
} from '@aurboda/api-spec'
import { useLocation, useRoute } from 'preact-iso'
import { useState } from 'preact/hooks'

import { ConfirmButton } from '../../components/ConfirmButton'
import { ExerciseCatalogPicker } from '../../components/ExerciseCatalogPicker'
import { MetricPicker } from '../../components/MetricPicker'
import { formatSourceLabel } from '../../utils/sourceLabel'
import '../AddData/style.css'
import { errorText, NoScorecardYet } from './Edit'
import {
  definitionOf,
  findTest,
  MEASURE_LABELS,
  newTestId,
  putTest,
  removeTest,
  templateTest,
  unitsOf,
} from './editModel'
import {
  useExerciseNames,
  useMetricSourcesSeen,
  useScorecard,
  useScorecardTemplates,
  useSetScorecard,
} from './queries'
import './style.scss'
import {
  defaultRemindDaysOf,
  type ErrorField,
  emptyForm,
  formErrors,
  formOf,
  type LevelForm,
  type LevelPer,
  levelUnit,
  rowOf,
  type SideForm,
  sideLabel,
  sourceOptions,
  type TestForm,
  withBySex,
  withSource,
  withTemplateLevels,
} from './testForm'

const BACK = '/fitness/edit'

interface ChoiceOption<T extends string> {
  label: string
  value: T
}

const Choice = <T extends string>({
  legend,
  name,
  onChange,
  options,
  value,
}: {
  legend: string
  name: string
  onChange: (value: T) => void
  options: ChoiceOption<T>[]
  value: T
}) => (
  <fieldset class={`add-when fitness-choice fitness-choice--${options.length}`}>
    <legend>{legend}</legend>
    <div class="add-when-options">
      {options.map((o) => (
        <label key={o.value} class={`add-when-option${o.value === value ? ' selected' : ''}`}>
          <input
            type="radio"
            name={name}
            value={o.value}
            checked={o.value === value}
            onChange={() => onChange(o.value)}
          />
          {o.label}
        </label>
      ))}
    </div>
  </fieldset>
)

const FieldError = ({ message }: { message: string | undefined }) =>
  message ? <p class="error fitness-field-error">{message}</p> : null

const KIND_OPTIONS: ChoiceOption<TestForm['kind']>[] = [
  { label: 'Metric', value: 'metric' },
  { label: 'Strength record', value: 'record' },
]

const PICK_OPTIONS: ChoiceOption<TestForm['pick']>[] = [
  { label: 'The latest value', value: 'latest' },
  { label: 'The best in the window', value: 'best' },
]

const BETTER_OPTIONS: ChoiceOption<TestForm['better']>[] = [
  { label: 'Higher', value: 'higher' },
  { label: 'Lower', value: 'lower' },
]

const PER_OPTIONS: ChoiceOption<LevelPer>[] = [
  { label: 'A fixed number', value: 'none' },
  { label: 'My height', value: 'height' },
  { label: 'My bodyweight', value: 'bodyweight' },
]

const MEASURES: ScorecardRecordMeasure[] = ['max_reps', 'max_time', 'max_weight', 'e1rm']

const PER_HELP: Record<LevelPer, string | null> = {
  bodyweight: 'Times your bodyweight in kg: 1 means lifting your own weight.',
  height: 'Times your height in cm: 1 means a jump as long as you are tall.',
  none: null,
}

const MetricSide = ({
  error,
  label,
  onChange,
  side,
}: {
  error: string | undefined
  label: string
  onChange: (side: SideForm) => void
  side: SideForm
}) => (
  <div class="fitness-field">
    <span class="fitness-label">{label}</span>
    <MetricPicker
      value={side.metric}
      includeCatalog
      writable={false}
      exclude={fitnessScoreMetrics}
      onChange={(metric) => onChange({ ...side, metric })}
    />
    <FieldError message={error} />
  </div>
)

const ExerciseSide = ({
  error,
  label,
  onChange,
  side,
}: {
  error: string | undefined
  label: string
  onChange: (side: SideForm) => void
  side: SideForm
}) => {
  const [changing, setChanging] = useState(false)
  const names = useExerciseNames(side.exercise_key ? [side.exercise_key] : [])
  const picking = changing || side.exercise_key === ''
  return (
    <div class="fitness-field">
      <span class="fitness-label">{label}</span>
      {side.use_name ? (
        <input
          type="text"
          class="fitness-input"
          aria-label={`${label}: the exercise name you logged`}
          maxLength={200}
          value={side.exercise_name}
          onInput={(e) => onChange({ ...side, exercise_name: (e.target as HTMLInputElement).value })}
        />
      ) : picking ? (
        <ExerciseCatalogPicker
          onPick={(entry) => {
            onChange({ ...side, exercise_key: entry.key })
            setChanging(false)
          }}
        />
      ) : (
        <div class="fitness-exercise-chosen">
          <span>{names[side.exercise_key] ?? side.exercise_key}</span>
          <button type="button" class="btn-secondary" onClick={() => setChanging(true)}>
            Change
          </button>
        </div>
      )}
      <button
        type="button"
        class="fitness-link-btn"
        onClick={() => onChange({ ...side, use_name: !side.use_name })}
      >
        {side.use_name ? 'Pick from the catalogue instead' : 'Use a name I logged instead'}
      </button>
      <FieldError message={error} />
    </div>
  )
}

const Side = (props: {
  error: string | undefined
  kind: TestForm['kind']
  label: string
  onChange: (side: SideForm) => void
  side: SideForm
}) => (props.kind === 'metric' ? <MetricSide {...props} /> : <ExerciseSide {...props} />)

const Sources = ({ form, set }: { form: TestForm; set: (patch: Partial<TestForm>) => void }) => {
  const metrics = [form.left.metric, ...(form.paired ? [form.right.metric] : [])].filter((m) => m !== '')
  const seen = useMetricSourcesSeen(metrics)
  const options = sourceOptions(seen.sources, form.sources)
  return (
    <details class="fitness-details" open={form.sources.length > 0}>
      <summary>Only from certain sources</summary>
      {seen.loading && <p class="loading">Loading...</p>}
      {!seen.loading && options.length === 0 && <p class="fitness-muted">No data from any source yet.</p>}
      <div class="fitness-checks">
        {options.map((source) => (
          <label key={source} class="fitness-check">
            <input
              type="checkbox"
              checked={form.sources.includes(source)}
              onChange={(e) =>
                set({ sources: withSource(form.sources, source, (e.target as HTMLInputElement).checked) })
              }
            />
            <span>{formatSourceLabel(source)}</span>
          </label>
        ))}
      </div>
      <p class="fitness-muted">None checked means every source.</p>
    </details>
  )
}

const LevelInputs = ({
  bySex,
  error,
  label,
  level,
  onChange,
  unit,
}: {
  bySex: boolean
  error: string | undefined
  label: string
  level: LevelForm
  onChange: (level: LevelForm) => void
  unit: string | null
}) => {
  const input = (key: keyof LevelForm, aria: string) => (
    <input
      type="text"
      inputMode="decimal"
      class="fitness-input"
      aria-label={aria}
      value={level[key]}
      onInput={(e) => onChange({ ...level, [key]: (e.target as HTMLInputElement).value })}
    />
  )
  return (
    <div class="fitness-field">
      <span class="fitness-label">
        {label}
        {unit && <span class="fitness-unit"> ({unit})</span>}
      </span>
      {bySex ? (
        <div class="fitness-sex-inputs">
          <label>
            <span class="fitness-sublabel">Women</span>
            {input('female', `${label}, women`)}
          </label>
          <label>
            <span class="fitness-sublabel">Men</span>
            {input('male', `${label}, men`)}
          </label>
          <label>
            <span class="fitness-sublabel">No sex set</span>
            {input('value', `${label}, no sex set`)}
          </label>
        </div>
      ) : (
        input('value', label)
      )}
      <FieldError message={error} />
    </div>
  )
}

const Points = ({
  errors,
  form,
  set,
  setForm,
  templateRow,
  unit,
}: {
  errors: Partial<Record<ErrorField, string>>
  form: TestForm
  set: (patch: Partial<TestForm>) => void
  setForm: (fn: (form: TestForm) => TestForm) => void
  templateRow: ScorecardRow | null
  unit: string | undefined
}) => (
  <section class="fitness-group" aria-labelledby="fitness-points-heading">
    <div class="fitness-group-head">
      <h2 id="fitness-points-heading">Points</h2>
      {templateRow && (
        <button
          type="button"
          class="fitness-link-btn"
          onClick={() => setForm((f) => withTemplateLevels(f, templateRow))}
        >
          Reset to the template
        </button>
      )}
    </div>
    <Choice
      legend="Compared with"
      name="fitness-per"
      options={PER_OPTIONS}
      value={form.per}
      onChange={(per) => set({ per })}
    />
    <label class="fitness-check">
      <input
        type="checkbox"
        checked={form.by_sex}
        onChange={(e) => setForm((f) => withBySex(f, (e.target as HTMLInputElement).checked))}
      />
      <span>Different levels for women and men</span>
    </label>
    <div class="fitness-levels">
      <LevelInputs
        label="100 points at"
        bySex={form.by_sex}
        level={form.reference}
        error={errors.reference}
        unit={levelUnit(form, unit)}
        onChange={(reference) => set({ reference })}
      />
      <LevelInputs
        label="Minimum mark at"
        bySex={form.by_sex}
        level={form.minimum}
        error={errors.minimum}
        unit={levelUnit(form, unit)}
        onChange={(minimum) => set({ minimum })}
      />
    </div>
    {form.by_sex && (
      <p class="fitness-muted">
        No sex set: used when your sex is not set in Settings, and for a sex left empty.
      </p>
    )}
    {PER_HELP[form.per] && <p class="fitness-muted">{PER_HELP[form.per]}</p>}
    <p class="fitness-muted">
      Leave 100 points at empty to show the value without points. The minimum is only a mark on the test.
    </p>
    <details class="fitness-details" open={form.zero_at !== ''}>
      <summary>More</summary>
      <label class="fitness-field">
        <span class="fitness-label">0 points at</span>
        <input
          type="text"
          inputMode="decimal"
          class="fitness-input"
          value={form.zero_at}
          onInput={(e) => set({ zero_at: (e.target as HTMLInputElement).value })}
        />
      </label>
      <FieldError message={errors.zero_at} />
      <p class="fitness-muted">
        By default 0 is worth 0 points, or for a lower-is-better test the points are 100 × level ÷ value. Set
        this to draw a straight line from here to the 100 points level instead: below that level, or above it
        when lower is better.
      </p>
    </details>
  </section>
)

const TestFormView = ({
  areaId,
  definition,
  existing,
  unit,
}: {
  areaId: string
  definition: ScorecardDefinition
  existing: ScorecardRow | null
  unit: string | undefined
}) => {
  const { route } = useLocation()
  const save = useSetScorecard()
  const templates = useScorecardTemplates()
  const [form, setFormState] = useState<TestForm>(() => (existing ? formOf(existing) : emptyForm()))
  const [touched, setTouched] = useState<boolean>(existing !== null)
  const setForm = (fn: (form: TestForm) => TestForm) => {
    setTouched(true)
    setFormState(fn)
  }
  const set = (patch: Partial<TestForm>) => setForm((f) => ({ ...f, ...patch }))
  const errors = formErrors(form)
  const shown = touched ? errors : {}
  const valid = Object.keys(errors).length === 0
  const pending = save.isPending
  const templateRow = existing ? templateTest(templates.data ?? [], existing.id) : null

  const submit = () => {
    if (!valid) return
    const id = existing?.id ?? newTestId(definition, form.name)
    save.mutate(putTest(definition, areaId, rowOf(form, id)), { onSuccess: () => route(BACK) })
  }

  const remove = () => {
    if (!existing) return
    save.mutate(removeTest(definition, existing.id), { onSuccess: () => route(BACK) })
  }

  return (
    <form
      class="fitness-card fitness-test-form"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <label class="fitness-field">
        <span class="fitness-label">Name</span>
        <input
          type="text"
          class="fitness-input"
          maxLength={80}
          value={form.name}
          onInput={(e) => set({ name: (e.target as HTMLInputElement).value })}
        />
        <FieldError message={shown.name} />
      </label>

      <Choice
        legend="Value from"
        name="fitness-kind"
        options={KIND_OPTIONS}
        value={form.kind}
        onChange={(kind) => set({ kind })}
      />

      <Side
        kind={form.kind}
        label={sideLabel(form, 'left')}
        side={form.left}
        error={shown.left}
        onChange={(left) => set({ left })}
      />

      {form.kind === 'metric' ? (
        <>
          <Choice
            legend="Counts"
            name="fitness-pick"
            options={PICK_OPTIONS}
            value={form.pick}
            onChange={(pick) => set({ pick })}
          />
          <Sources form={form} set={set} />
        </>
      ) : (
        <label class="fitness-field">
          <span class="fitness-label">Measure</span>
          <select
            class="fitness-input"
            value={form.measure}
            onChange={(e) =>
              set({ measure: (e.target as HTMLSelectElement).value as ScorecardRecordMeasure })
            }
          >
            {MEASURES.map((m) => (
              <option key={m} value={m}>
                {MEASURE_LABELS[m]}
              </option>
            ))}
          </select>
        </label>
      )}

      <div class="fitness-field">
        <label class="fitness-check">
          <input
            type="checkbox"
            checked={form.paired}
            onChange={(e) => set({ paired: (e.target as HTMLInputElement).checked })}
          />
          <span>This test has a left and a right side</span>
        </label>
        {form.paired && <p class="fitness-muted">The weaker side counts.</p>}
      </div>
      {form.paired && (
        <Side
          kind={form.kind}
          label={sideLabel(form, 'right')}
          side={form.right}
          error={shown.right}
          onChange={(right) => set({ right })}
        />
      )}

      <label class="fitness-field">
        <span class="fitness-label">Looks back, months</span>
        <input
          type="number"
          class="fitness-input fitness-input--short"
          min={1}
          max={60}
          step={1}
          value={form.window_months}
          onInput={(e) => set({ window_months: (e.target as HTMLInputElement).value })}
        />
        <span class="fitness-muted">A result counts for this long.</span>
        <FieldError message={shown.window_months} />
      </label>

      <div class="fitness-field">
        <label class="fitness-check">
          <input
            type="checkbox"
            checked={form.remind}
            onChange={(e) => set({ remind: (e.target as HTMLInputElement).checked })}
          />
          <span>Remind me before the result leaves the scorecard</span>
        </label>
      </div>
      {form.remind && (
        <label class="fitness-field">
          <span class="fitness-label">Days before</span>
          <input
            type="number"
            class="fitness-input fitness-input--short"
            min={1}
            max={SCORECARD_REMIND_DAYS_MAX}
            step={1}
            placeholder={String(defaultRemindDaysOf(form))}
            value={form.remind_days_before}
            onInput={(e) => set({ remind_days_before: (e.target as HTMLInputElement).value })}
          />
          <span class="fitness-muted">Empty means {defaultRemindDaysOf(form)} days.</span>
          <FieldError message={shown.remind_days_before} />
        </label>
      )}

      {form.kind === 'metric' && (
        <Choice
          legend="Better is"
          name="fitness-better"
          options={BETTER_OPTIONS}
          value={form.better}
          onChange={(better) => set({ better })}
        />
      )}

      <Points errors={shown} form={form} set={set} setForm={setForm} templateRow={templateRow} unit={unit} />

      {save.isError && <p class="error">{errorText(save.error)}</p>}
      <div class="fitness-form-actions">
        {existing && (
          <ConfirmButton
            label="Remove test"
            confirmMessage={`Remove ${existing.name}?`}
            isPending={pending}
            pendingLabel="Removing…"
            disabled={pending}
            onConfirm={remove}
          />
        )}
        <button type="submit" class="btn-primary" disabled={pending || !valid}>
          {pending ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  )
}

const Body = ({ id, area }: { area: string | undefined; id: string | undefined }) => {
  const query = useScorecard()
  if (query.isLoading) return <p class="loading">Loading...</p>
  if (query.isError) return <p class="error">Failed to load the fitness scorecard</p>
  const scorecard = query.data?.scorecard
  if (!scorecard) return <NoScorecardYet />
  const definition = definitionOf(scorecard)
  if (id) {
    const found = findTest(definition, id)
    if (!found) {
      return (
        <p>
          This test no longer exists. <a href={BACK}>Edit scorecard</a>
        </p>
      )
    }
    return (
      <TestFormView
        key={id}
        areaId={found.areaId}
        definition={definition}
        existing={found.row}
        unit={unitsOf(scorecard)[id]}
      />
    )
  }
  if (!area || !definition.areas.some((a) => a.id === area)) {
    return (
      <p>
        That area no longer exists. <a href={BACK}>Edit scorecard</a>
      </p>
    )
  }
  return (
    <TestFormView
      key={`new-${area}`}
      areaId={area}
      definition={definition}
      existing={null}
      unit={undefined}
    />
  )
}

/** One test of the scorecard: where its value comes from, how far back it looks and what scores 100. */
export function FitnessTestEditor() {
  const { params } = useRoute()
  const { query } = useLocation()
  const id = params.id as string | undefined
  return (
    <div class="page page--narrow fitness-page">
      <p class="fitness-back">
        <a href={BACK}>← Edit scorecard</a>
      </p>
      <h1>{id ? 'Edit test' : 'New test'}</h1>
      <Body id={id} area={query.area} />
    </div>
  )
}
