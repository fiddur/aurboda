import {
  type ActivityMeasure,
  activityMeasureLabels,
  type Challenge,
  type ChallengeAggregation,
  type ChallengeBucketSizeChoice,
  type CreateChallengeBody,
  isChangeAggregation,
  type ShareVisibility,
} from '@aurboda/api-spec'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'preact/hooks'

import type { ChallengePrefill, RecordMeasure } from '../../components/challengePrefill'

import { ActivityTypePicker } from '../../components/ActivityTypePicker'
import { MetricPicker } from '../../components/MetricPicker'
import { SHARE_VISIBILITY_OPTIONS, VisibilitySelector } from '../../components/VisibilitySelector'
import {
  type ActivityTypeDefinition,
  createChallenge,
  fetchActivityFieldValues,
  fetchActivityRecords,
  fetchActivityTypeDefinitions,
} from '../../state/api'
import { measurableTypes, measureFilter, measureOptions } from '../../utils/measures'
import { joinNames } from '../Fitness/fitnessModel'
import { useScorecard, useScorecardTemplates } from '../Fitness/queries'
import { SETS_PATH, STRENGTH_TYPE } from '../Strength/constants'
import { assessmentOptions, cardProblem, cardSize } from './assessment-card'
import { UPDATES_HINT, UPDATES_LABEL } from './ChallengeUpdates'
import {
  browserTz,
  dateToEndIso,
  dateToStartIso,
  defaultWeekRange,
  thisMonthRange,
  thisWeekRange,
  threeMonthRange,
} from './date-range'
import {
  aggregationOptions,
  assessmentForm,
  buildSpec,
  changeSpec,
  emptySpecForm,
  improvementName,
  isScorable,
  type SpecChange,
  type SpecForm,
  startingForm,
  startingMeasures,
  strengthScoreOptions,
  withKnownScore,
} from './spec-form'
import { sharingNote } from './spec-label'
import './style.css'

const selectValue = (e: Event): string => (e.target as HTMLSelectElement).value

/** The values an activity type's item field has been logged with, such as the exercises of strength sessions. */
function FieldValueSelect({
  empty,
  enabled = true,
  label,
  onChange,
  path,
  pattern,
  value,
}: {
  empty: string
  enabled?: boolean
  label: string
  onChange: (value: string) => void
  path: string
  pattern: string
  value: string | undefined
}) {
  const { data: fieldValues } = useQuery({
    enabled,
    queryFn: () => fetchActivityFieldValues(pattern, path),
    queryKey: ['activity-field-values', pattern, path],
    staleTime: 5 * 60 * 1000,
  })
  const valueKnown = !value || fieldValues?.values.some((v) => v.value === value)
  return (
    <label>
      {label}
      <select value={value ?? ''} onChange={(e) => onChange(selectValue(e))}>
        <option value="">{empty}</option>
        {!valueKnown && <option value={value}>{value}</option>}
        {fieldValues?.values.map((v) => (
          <option key={v.value} value={v.value}>
            {v.value}
          </option>
        ))}
      </select>
    </label>
  )
}

/** For an activity type with list items: score a measure of them, optionally for one item value (exercise). */
function MeasureFields({
  form,
  typeDef,
  onChange,
}: {
  form: SpecForm
  typeDef: ActivityTypeDefinition
  onChange: (change: SpecChange) => void
}) {
  const filter = measureFilter(typeDef)

  return (
    <div class="challenge-create-row">
      <label>
        Measure
        <select
          value={form.measure ?? ''}
          onChange={(e) =>
            onChange({
              kind: 'measure',
              measure: (selectValue(e) || undefined) as ActivityMeasure | undefined,
            })
          }
        >
          <option value="">Duration / count</option>
          {measureOptions().map(({ label, value }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {form.measure && filter && (
        <FieldValueSelect
          empty="All"
          label={filter.label}
          path={filter.path}
          pattern={form.pattern}
          value={form.filter_value}
          onChange={(value) => onChange({ kind: 'filter', path: filter.path, value })}
        />
      )}
    </div>
  )
}

/** The scorecard to compete on, copied into the challenge. */
function AssessmentFields({ form, onChange }: { form: SpecForm; onChange: (form: SpecForm) => void }) {
  const own = useScorecard()
  const templates = useScorecardTemplates()
  const [chosen, setChosen] = useState<string>()
  const options = useMemo(
    () => (own.isPending ? [] : assessmentOptions(own.data?.scorecard, templates.data ?? [])),
    [own.isPending, own.data, templates.data],
  )
  const option = options.find((o) => o.value === chosen) ?? options[0]

  useEffect(() => {
    if (option) onChange(assessmentForm(option.card))
  }, [option])

  if (!option) {
    const failed = templates.isError || (templates.isSuccess && !own.isPending)
    return (
      <p class="challenge-start-note" role={failed ? 'alert' : undefined}>
        {failed ? 'The scorecards could not be loaded. Try again in a while.' : 'Loading the scorecards…'}
      </p>
    )
  }

  return (
    <>
      <label>
        Scorecard
        <select value={option.value} onChange={(e) => setChosen(selectValue(e))}>
          {options.map(({ label, value }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <p class="challenge-start-note">
        {form.scorecard && (cardProblem(form.scorecard) ?? `${cardSize(form.scorecard)}.`)}
        {option.leftOut.length > 0 &&
          ` Left out, since other servers do not have them: ${joinNames(option.leftOut)}.`}
      </p>
    </>
  )
}

function StrengthFields({ form, onChange }: { form: SpecForm; onChange: (form: SpecForm) => void }) {
  return (
    <label>
      Score
      <select
        value={form.pattern}
        onChange={(e) => {
          const { group } = strengthScoreOptions.find((o) => o.value === selectValue(e)) ?? {}
          onChange(startingForm({ new: 'strength', ...(group ? { group } : {}) }))
        }}
      >
        {strengthScoreOptions.map(({ label, value }) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </label>
  )
}

/** An exercise and the record to improve; the records it has decide which are offered, so a hold gets its time. */
function ExerciseFields({ form, onChange }: { form: SpecForm; onChange: (form: SpecForm) => void }) {
  const exercise = form.filter_value ?? ''
  const { data } = useQuery({
    enabled: exercise !== '',
    queryFn: () => fetchActivityRecords(STRENGTH_TYPE, { filter_field: SETS_PATH, filter_value: exercise }),
    queryKey: ['activity-records', STRENGTH_TYPE, SETS_PATH, exercise],
    staleTime: 5 * 60 * 1000,
  })
  const measures = startingMeasures(exercise ? (data?.records.map((r) => r.measure) ?? []) : [], form.measure)
  const change = (next: { exercise: string; measure: RecordMeasure | undefined }) =>
    onChange(startingForm({ ...next, new: 'exercise' }))
  const measure = measures.find((m) => m === form.measure)

  useEffect(() => {
    if (!measure) change({ exercise, measure: measures[0] })
  }, [measure, measures[0]])

  return (
    <div class="challenge-create-row">
      <FieldValueSelect
        empty="Choose an exercise"
        label="Exercise"
        path={SETS_PATH}
        pattern={STRENGTH_TYPE}
        value={form.filter_value}
        onChange={(value) => change({ exercise: value, measure })}
      />
      <label>
        Record
        <select
          value={measure}
          onChange={(e) => change({ exercise, measure: selectValue(e) as RecordMeasure })}
        >
          {measures.map((m) => (
            <option key={m} value={m}>
              {activityMeasureLabels[m]}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}

/** What is measured, and how it becomes a score. */
function SourceFields({ form, onChange }: { form: SpecForm; onChange: (change: SpecChange) => void }) {
  const { data: activityTypes = [] } = useQuery({
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 5 * 60 * 1000,
  })
  const measurableTypeDef =
    form.source_type === 'activity_type' && form.pattern
      ? measurableTypes(activityTypes).find((d) => d.name === form.pattern)
      : undefined

  return (
    <>
      <label>
        Measures
        <select
          value={form.source_type}
          onChange={(e) =>
            onChange({ kind: 'source_type', source_type: selectValue(e) as 'metric' | 'activity_type' })
          }
        >
          <option value="metric">Metric</option>
          <option value="activity_type">Activity type</option>
        </select>
      </label>

      <label>
        {form.source_type === 'metric' ? 'Metric' : 'Activity type'}
        {form.source_type === 'metric' ? (
          <MetricPicker value={form.pattern} onChange={(pattern) => onChange({ kind: 'pattern', pattern })} />
        ) : (
          <ActivityTypePicker
            value={form.pattern}
            onChange={(pattern) => onChange({ kind: 'pattern', pattern })}
          />
        )}
      </label>

      {measurableTypeDef && <MeasureFields form={form} typeDef={measurableTypeDef} onChange={onChange} />}

      <div class="challenge-create-row">
        <label>
          Aggregation
          <select
            value={form.aggregation}
            onChange={(e) =>
              onChange({ aggregation: selectValue(e) as ChallengeAggregation, kind: 'aggregation' })
            }
          >
            {aggregationOptions(form).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        {form.aggregation !== 'pct_change' && (
          <label>
            Unit
            <input
              type="text"
              value={form.unit}
              placeholder={form.source_type === 'metric' ? 'e.g. steps' : 'e.g. hours'}
              onInput={(e) => onChange({ kind: 'unit', unit: (e.target as HTMLInputElement).value })}
            />
          </label>
        )}
      </div>
    </>
  )
}

type StartingPoint = ChallengePrefill['new'] | 'custom'

const STARTING_POINTS: { label: string; value: StartingPoint }[] = [
  { label: 'Fitness assessment', value: 'assessment' },
  { label: 'Strength score', value: 'strength' },
  { label: 'An exercise', value: 'exercise' },
  { label: 'Custom', value: 'custom' },
]

function StartingPoints({
  onChange,
  value,
}: {
  onChange: (value: StartingPoint) => void
  value: StartingPoint
}) {
  return (
    <>
      <div class="segmented" role="group" aria-label="Start from">
        {STARTING_POINTS.map((point) => (
          <button
            key={point.value}
            type="button"
            class={`segmented-item${point.value === value ? ' active' : ''}`}
            aria-pressed={point.value === value}
            onClick={() => onChange(point.value)}
          >
            {point.label}
          </button>
        ))}
      </div>
      {value !== 'custom' && (
        <p class="challenge-start-note">
          {value === 'assessment'
            ? 'Scored by the points each member gains on the tests, from where they start.'
            : 'Scored by how much each member improves, in percent of where they start.'}
        </p>
      )}
    </>
  )
}

const Checkbox = ({
  checked,
  hint,
  label,
  onChange,
}: {
  checked: boolean
  hint: string
  label: string
  onChange: (checked: boolean) => void
}) => (
  <label class="challenge-checkbox">
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange((e.target as HTMLInputElement).checked)}
    />
    <span>
      {label}
      <small>{hint} You can change this later.</small>
    </span>
  </label>
)

function StartNote({ bucketSize, form }: { bucketSize: ChallengeBucketSizeChoice; form: SpecForm }) {
  const note = isScorable(form) ? sharingNote(buildSpec(form, bucketSize)) : undefined
  return note ? <p class="challenge-start-note">You take part yourself. {note}</p> : null
}

export function CreateChallengeForm({
  onCancel,
  onCreated,
  prefill,
}: {
  onCancel: () => void
  onCreated: (challenge: Challenge) => void
  prefill?: ChallengePrefill
}) {
  const initialRange = prefill ? threeMonthRange() : defaultWeekRange()
  const [startingPoint, setStartingPoint] = useState<StartingPoint>(prefill?.new ?? 'custom')
  const [form, setForm] = useState<SpecForm>(() => (prefill ? startingForm(prefill) : emptySpecForm))
  const [name, setName] = useState(() => improvementName(form))
  const [startDate, setStartDate] = useState(initialRange.start)
  const [endDate, setEndDate] = useState(initialRange.end)
  const [bucketSize, setBucketSize] = useState<ChallengeBucketSizeChoice>('auto')
  const [visibility, setVisibility] = useState<ShareVisibility>('unlisted')
  const [announceWinner, setAnnounceWinner] = useState(true)
  const [updatesChoice, setUpdatesChoice] = useState<boolean>()

  const change = (c: SpecChange) => setForm((f) => changeSpec(f, c))

  const fillIn = (next: SpecForm) => {
    setName((n) => (n.trim() === '' || n === improvementName(form) ? improvementName(next) : n))
    setForm(next)
  }

  const createMutation = useMutation({
    mutationFn: (body: CreateChallengeBody) => createChallenge(body),
    onError: () => alert('Failed to create the challenge. Please try again.'),
    onSuccess: (challenge) => {
      setName('')
      setUpdatesChoice(undefined)
      if (startingPoint === 'custom') {
        setForm((f) => ({ ...changeSpec(f, { kind: 'pattern', pattern: '' }), unit: '' }))
      } else {
        setStartingPoint('custom')
        setForm(emptySpecForm)
        applyRange(defaultWeekRange())
      }
      onCreated(challenge)
    },
  })

  const applyRange = ({ start, end }: { start: string; end: string }) => {
    setStartDate(start)
    setEndDate(end)
  }

  const chooseStartingPoint = (value: StartingPoint) => {
    if (value === startingPoint) return
    setStartingPoint(value)
    if (value === 'custom') {
      setForm(withKnownScore)
      return
    }
    fillIn(startingForm({ new: value }))
    applyRange(threeMonthRange())
  }

  /** Undefined where there is no improvement to post. */
  const postUpdates = isChangeAggregation(form.aggregation)
    ? (updatesChoice ?? visibility === 'unlisted')
    : undefined

  const canSubmit = name.trim() && isScorable(form) && !createMutation.isPending

  const handleSubmit = (e: Event) => {
    e.preventDefault()
    if (!canSubmit) return
    createMutation.mutate({
      announce_updates: postUpdates,
      announce_winner: announceWinner,
      end_ts: dateToEndIso(endDate),
      name: name.trim(),
      spec: buildSpec(form, bucketSize),
      start_ts: dateToStartIso(startDate),
      timezone: browserTz(),
      visibility,
    })
  }

  return (
    <form class="challenge-create" onSubmit={handleSubmit}>
      <h2>New challenge</h2>
      <StartingPoints value={startingPoint} onChange={chooseStartingPoint} />
      <label>
        Name
        <input type="text" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
      </label>

      {startingPoint === 'assessment' && <AssessmentFields form={form} onChange={fillIn} />}
      {startingPoint === 'strength' && <StrengthFields form={form} onChange={fillIn} />}
      {startingPoint === 'exercise' && <ExerciseFields form={form} onChange={fillIn} />}
      {startingPoint === 'custom' && <SourceFields form={form} onChange={change} />}

      <div class="challenge-create-row">
        <label>
          From
          <input
            type="date"
            value={startDate}
            onInput={(e) => setStartDate((e.target as HTMLInputElement).value)}
          />
        </label>
        <label>
          To
          <input
            type="date"
            value={endDate}
            onInput={(e) => setEndDate((e.target as HTMLInputElement).value)}
          />
        </label>
      </div>
      <div class="challenge-quick-spans">
        <button type="button" class="btn-secondary" onClick={() => applyRange(thisWeekRange())}>
          This week
        </button>
        <button type="button" class="btn-secondary" onClick={() => applyRange(thisMonthRange())}>
          This month
        </button>
      </div>

      <label>
        Chart detail
        <select
          value={bucketSize}
          onChange={(e) => setBucketSize((e.target as HTMLSelectElement).value as ChallengeBucketSizeChoice)}
        >
          <option value="auto">Auto (adapts to the date range)</option>
          <option value="1d">Daily</option>
          <option value="1w">Weekly</option>
          <option value="1M">Monthly</option>
        </select>
      </label>

      <VisibilitySelector
        name="challenge-visibility"
        options={SHARE_VISIBILITY_OPTIONS}
        value={visibility}
        onChange={setVisibility}
      />
      <StartNote bucketSize={bucketSize} form={form} />

      <Checkbox
        checked={announceWinner}
        hint="Posts the final standings, tagging the winner."
        label="Announce the winner to my feed when it ends"
        onChange={setAnnounceWinner}
      />
      {postUpdates !== undefined && (
        <Checkbox
          checked={postUpdates}
          hint={UPDATES_HINT}
          label={UPDATES_LABEL}
          onChange={setUpdatesChoice}
        />
      )}

      <div class="create-panel-actions">
        <button type="submit" class="btn-primary" disabled={!canSubmit}>
          Create challenge
        </button>
        <button type="button" class="btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}
