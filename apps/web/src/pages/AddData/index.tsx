import {
  type ActivityTypeCatalogEntry,
  type CustomMetricDefinition,
  type DataFieldDefinition,
  type MetricCatalogEntry,
  type Timer,
  timerSummary,
} from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useEffect, useRef, useState } from 'preact/hooks'

import { definitionOrCatalogEntry } from '../../components/activityTypeCatalog'
import { ActivityTypePicker } from '../../components/ActivityTypePicker'
import { IconPreview } from '../../components/IconPreview'
import { ListFieldEditor } from '../../components/ListFieldEditor'
import { MetricPicker } from '../../components/MetricPicker'
import { RunningActivities } from '../../components/RunningActivities'
import { invalidateRunningViews } from '../../components/RunningActivities/queries'
import { enumValueLabel, fieldLabel, listFields, scalarFields } from '../../components/sessions/sessionView'
import { timerRunner } from '../../components/TimerPlayer/runner'
import { ActiveTimerPlayer } from '../../components/TimerPlayer/TimerPlayer'
import { WithPicker } from '../../components/WithPicker'
import { useAccountStorage } from '../../state/account-storage'
import {
  addActivity,
  addActivityTypeDefinition,
  addEntityComment,
  addMetric,
  apiErrorMessage,
  fetchActivityTypeCatalog,
  fetchActivityTypeDefinitions,
  fetchCustomMetrics,
  fetchMetricCatalog,
  fetchRecentActivities,
  startActivity,
  type ActivityType,
  type ActivityTypeDefinition,
} from '../../state/api'
import { useHeldPage } from '../../state/page-hold'
import { readWhenModes, rememberWhenMode, whenModeFor } from '../../state/whenMemory'
import { toDisplayName } from '../../utils/displayName'
import { buildActivityData, newTypeToCreate } from './activityData'
import { catalogUnitOptions, chosenCatalogUnit, metricLabel, plainMetricUnit } from './metricUnit'
import { distinctRecentTypes, recentTypesParams } from './recentTypes'
import { chosenTimer, timerChoices } from './timerChoice'
import {
  activityTimes,
  endsBeforeStart,
  initialTimes,
  initialWhen,
  lengthLabel,
  missingTime,
  startForLength,
  submitLabel,
  type WhenMode,
  type WhenTimes,
} from './when'
import './style.css'

type Tab = 'activity' | 'metric'

interface Success {
  text: string
  href?: string
}

const TYPE_INPUT_ID = 'add-activity-type'

const SuccessBox = ({ success }: { success: Success }) => (
  <div class="add-success" role="status">
    {success.text}
    {success.href && (
      <>
        {' '}
        <a href={success.href}>Open it</a>
      </>
    )}
  </div>
)

const CommentField = ({
  open,
  value,
  onOpen,
  onChange,
}: {
  open: boolean
  value: string
  onOpen: () => void
  onChange: (value: string) => void
}) => {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (open) ref.current?.focus()
  }, [open])

  if (!open) {
    return (
      <button type="button" class="add-comment-toggle" onClick={onOpen}>
        Add a comment
      </button>
    )
  }
  return (
    <div class="form-field">
      <label for="add-comment">Comment</label>
      <textarea
        id="add-comment"
        ref={ref}
        value={value}
        onInput={(e) => onChange((e.target as HTMLTextAreaElement).value)}
        placeholder="Optional comment"
        rows={2}
      />
    </div>
  )
}

const SchemaFieldInput = ({
  field,
  value,
  onChange,
}: {
  field: DataFieldDefinition
  value: string
  onChange: (value: string) => void
}) => {
  const label = field.label ?? field.name.replaceAll('_', ' ').replace(/^\w/, (c) => c.toUpperCase())
  const unitSuffix = field.unit ? ` (${field.unit})` : ''

  if (field.type === 'boolean') {
    return (
      <div class="form-check">
        <input
          type="checkbox"
          id={`data-${field.name}`}
          checked={value === 'true'}
          onChange={(e) => onChange((e.target as HTMLInputElement).checked ? 'true' : '')}
        />
        <label for={`data-${field.name}`}>{label}</label>
      </div>
    )
  }

  if (field.type === 'string' && field.enum_values) {
    return (
      <div class="form-field">
        <label>{label}</label>
        <select value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
          <option value="">-- Select --</option>
          {field.enum_values.map((v) => (
            <option key={v} value={v}>
              {enumValueLabel(v)}
            </option>
          ))}
        </select>
      </div>
    )
  }

  return (
    <div class="form-field">
      <label>{`${label}${unitSuffix}`}</label>
      <input
        type={field.type === 'number' ? 'number' : 'text'}
        step={field.type === 'number' ? 'any' : undefined}
        min={field.type === 'number' ? field.min : undefined}
        max={field.type === 'number' ? field.max : undefined}
        value={value}
        onInput={(e) => onChange((e.target as HTMLInputElement).value)}
        placeholder={`Optional ${label.toLowerCase()}`}
      />
    </div>
  )
}

const RecentTypeChips = ({
  catalogEntries,
  onPick,
  selected,
  typeDefs,
  typeDefsLoaded,
}: {
  catalogEntries: ActivityTypeCatalogEntry[]
  onPick: (type: string) => void
  selected: string
  typeDefs: ActivityTypeDefinition[]
  typeDefsLoaded: boolean
}) => {
  const params = recentTypesParams(typeDefs)
  const { data: recentTypes = [] } = useQuery({
    enabled: typeDefsLoaded,
    queryFn: () => fetchRecentActivities(params),
    queryKey: ['recent-activities', 'add-data', params.types],
    select: (data) => distinctRecentTypes(data?.activities ?? []),
    staleTime: 60 * 1000,
  })
  if (recentTypes.length === 0) return null

  return (
    <div class="add-recent-types">
      <span class="add-recent-label">Recent</span>
      {recentTypes.map((name) => {
        const def = definitionOrCatalogEntry(name, typeDefs, catalogEntries)
        return (
          <button
            key={name}
            type="button"
            class="add-recent-chip"
            aria-pressed={name === selected}
            onClick={() => onPick(name)}
          >
            {def?.icon && <IconPreview icon={def.icon} size={16} />}
            {def?.display_name || toDisplayName(name)}
          </button>
        )
      })}
    </div>
  )
}

const WHEN_OPTIONS: { mode: WhenMode; label: string }[] = [
  { label: 'Starting now', mode: 'now' },
  { label: 'Earlier', mode: 'earlier' },
  { label: 'A moment', mode: 'moment' },
]

const WhenControl = ({ mode, onChange }: { mode: WhenMode; onChange: (mode: WhenMode) => void }) => (
  <fieldset class="add-when">
    <legend>When</legend>
    <div class="add-when-options">
      {WHEN_OPTIONS.map((option) => (
        <label key={option.mode} class={`add-when-option${option.mode === mode ? ' selected' : ''}`}>
          <input
            type="radio"
            name="add-when"
            value={option.mode}
            checked={option.mode === mode}
            onChange={() => onChange(option.mode)}
          />
          {option.label}
        </label>
      ))}
    </div>
  </fieldset>
)

/** "No timer" and one chip per timer of the type, for Starting now; nothing when there are none. */
const TimerChips = ({
  choices,
  selected,
  onPick,
}: {
  choices: Timer[]
  selected: string | undefined
  onPick: (id: string | undefined) => void
}) =>
  choices.length === 0 ? null : (
    <div class="form-field">
      <span class="add-timer-label" id="add-timer-label">
        Timer
      </span>
      <div class="add-recent-types" role="group" aria-labelledby="add-timer-label">
        <button
          type="button"
          class="add-recent-chip"
          aria-pressed={selected === undefined}
          onClick={() => onPick(undefined)}
        >
          No timer
        </button>
        {choices.map((timer) => (
          <button
            key={timer.id}
            type="button"
            class="add-recent-chip"
            aria-pressed={timer.id === selected}
            onClick={() => onPick(timer.id)}
          >
            {timerSummary(timer)}
          </button>
        ))}
      </div>
    </div>
  )

const QUICK_LENGTHS: { label: string; minutes: number }[] = [
  { label: '15 min', minutes: 15 },
  { label: '30 min', minutes: 30 },
  { label: '1 h', minutes: 60 },
]

const TimeInput = ({
  id,
  label,
  value,
  onChange,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
}) => (
  <div class="form-field">
    <label for={id}>{label}</label>
    <input
      id={id}
      type="datetime-local"
      value={value}
      onInput={(e) => onChange((e.target as HTMLInputElement).value)}
    />
  </div>
)

const EarlierFields = ({ times, onChange }: { times: WhenTimes; onChange: (times: WhenTimes) => void }) => {
  const reversed = endsBeforeStart(times.start, times.end)
  const length = lengthLabel(times.start, times.end)
  return (
    <>
      <div class="form-row">
        <TimeInput
          id="add-activity-start"
          label="Started"
          value={times.start}
          onChange={(start) => onChange({ ...times, start })}
        />
        <TimeInput
          id="add-activity-end"
          label="Ended"
          value={times.end}
          onChange={(end) => onChange({ ...times, end })}
        />
      </div>
      <div class="add-length-line">
        {reversed ? (
          <span class="add-length-error" role="alert">
            The end is before the start.
          </span>
        ) : (
          length && <span class="add-length">{length}</span>
        )}
        <span class="add-length-quick">
          {QUICK_LENGTHS.map((quick) => (
            <button
              key={quick.minutes}
              type="button"
              class="add-length-button"
              onClick={() => onChange({ ...times, start: startForLength(times.end, quick.minutes) })}
            >
              {quick.label}
            </button>
          ))}
        </span>
      </div>
    </>
  )
}

const WhenFields = ({
  mode,
  times,
  onChange,
}: {
  mode: WhenMode
  times: WhenTimes
  onChange: (times: WhenTimes) => void
}) => {
  if (mode === 'now') {
    return (
      <p class="form-hint add-when-hint">
        A timer starts when you press the button. Stop it here, on the dashboard or on the timeline.
      </p>
    )
  }
  if (mode === 'earlier') return <EarlierFields times={times} onChange={onChange} />
  return (
    <>
      <TimeInput
        id="add-activity-moment"
        label="Time"
        value={times.moment}
        onChange={(moment) => onChange({ ...times, moment })}
      />
      <p class="form-hint add-when-hint">Something with no length, like a coffee or a pill.</p>
    </>
  )
}

const ActivityTypeField = ({
  activityType,
  catalogEntries,
  missing,
  onPick,
  typeDefs,
  typeDefsLoaded,
}: {
  activityType: string
  catalogEntries: ActivityTypeCatalogEntry[]
  missing: boolean
  onPick: (type: string) => void
  typeDefs: ActivityTypeDefinition[]
  typeDefsLoaded: boolean
}) => (
  <div class="form-field">
    <label for={TYPE_INPUT_ID}>Activity type</label>
    {missing && (
      <span class="add-field-error" role="alert">
        Choose what you are doing first.
      </span>
    )}
    <ActivityTypePicker
      id={TYPE_INPUT_ID}
      includeCatalog
      invalid={missing}
      value={activityType}
      onChange={onPick}
    />
    <RecentTypeChips
      catalogEntries={catalogEntries}
      onPick={onPick}
      selected={activityType}
      typeDefs={typeDefs}
      typeDefsLoaded={typeDefsLoaded}
    />
  </div>
)

const ImportLine = () => (
  <p class="add-import-line">
    Have a FIT, GPX or TCX file? <a href="/data-sources/import/activity_files">Import it</a>
  </p>
)

const AddActivityForm = ({ prefill }: { prefill: string | undefined }) => {
  const queryClient = useQueryClient()
  const storage = useAccountStorage()
  const [activityType, setActivityType] = useState<ActivityType>('')
  const [typeMissing, setTypeMissing] = useState(false)
  const [when, setWhen] = useState<WhenMode>(() => initialWhen(prefill))
  const [whenChosen, setWhenChosen] = useState(() => initialWhen(prefill) !== 'now')
  const [times, setTimes] = useState<WhenTimes>(() => initialTimes(prefill, new Date()))
  const [timesSet, setTimesSet] = useState(() => initialWhen(prefill) !== 'now')
  const [title, setTitle] = useState('')
  const [notes, setNotes] = useState('')
  const [comment, setComment] = useState('')
  const [commentOpen, setCommentOpen] = useState(false)
  const [people, setPeople] = useState<string[]>([])
  const [structuredData, setStructuredData] = useState<Record<string, string>>({})
  const [listData, setListData] = useState<Record<string, Record<string, unknown>[]>>({})
  const [success, setSuccess] = useState<Success>()
  const [error, setError] = useState('')
  const [timerId, setTimerId] = useState<string>()
  useHeldPage([activityType, ...people].some(Boolean))

  const typeDefsQuery = useQuery({
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 30 * 60 * 1000,
  })
  const typeDefs = typeDefsQuery.data ?? []
  const { data: catalogEntries = [] } = useQuery({
    queryFn: fetchActivityTypeCatalog,
    queryKey: ['activityTypeCatalog'],
    select: (catalog) => catalog.entries,
    staleTime: 30 * 60 * 1000,
  })

  const selectedTypeDef = definitionOrCatalogEntry(activityType, typeDefs, catalogEntries)
  const dataSchema = selectedTypeDef?.data_schema
  const dataFields = scalarFields(dataSchema)
  const dataLists = listFields(dataSchema)
  const showExerciseNotesHint = activityType === 'exercise' && dataLists.length === 0
  const timers = timerChoices(selectedTypeDef, when)
  const timer = chosenTimer(timers, timerId)

  /** Times nobody has set follow the clock, however long the form has been open. */
  const refreshTimes = () => {
    if (!timesSet) setTimes(initialTimes(undefined, new Date()))
  }

  useEffect(() => {
    document.addEventListener('visibilitychange', refreshTimes)
    return () => document.removeEventListener('visibilitychange', refreshTimes)
  }, [timesSet])

  const changeTimes = (changed: WhenTimes) => {
    setTimes(changed)
    setTimesSet(true)
  }

  const pickType = (type: string) => {
    setActivityType(type)
    setTypeMissing(false)
    if (!whenChosen) setWhen(whenModeFor(type, readWhenModes(storage)))
    refreshTimes()
    setStructuredData({})
    setListData({})
    setTimerId(undefined)
  }

  const chooseWhen = (mode: WhenMode) => {
    setWhen(mode)
    setWhenChosen(true)
    refreshTimes()
  }

  const resetForm = () => {
    setWhenChosen(false)
    setError('')
    setTitle('')
    setNotes('')
    setComment('')
    setCommentOpen(false)
    setPeople([])
    setStructuredData({})
    setListData({})
    setTimes(initialTimes(undefined, new Date()))
    setTimesSet(false)
  }

  const startWithTimer = (chosen: Timer) => {
    const data = buildActivityData(dataSchema?.fields ?? [], structuredData, listData)
    const started = timerRunner.start({
      activity_type: activityType,
      fields: {
        ...(data ? { data } : {}),
        ...(notes ? { notes } : {}),
        ...(people.length > 0 ? { people } : {}),
        ...(title ? { title } : {}),
      },
      timer: chosen,
    })
    if (!started) {
      setError('A timer is already playing on this page: stop it first.')
      return
    }
    rememberWhenMode(activityType, 'now', storage)
    setSuccess({ text: 'Timer started: the activity is logged from the start sound.' })
    resetForm()
  }

  const mutation = useMutation({
    mutationFn: async (mode: WhenMode) => {
      const data = buildActivityData(dataSchema?.fields ?? [], structuredData, listData)
      const newType = newTypeToCreate(activityType, typeDefs, catalogEntries)
      if (newType) await addActivityTypeDefinition({ ...newType, separate_type: true })
      const body = {
        activity_type: activityType,
        ...(data ? { data } : {}),
        ...(notes ? { notes } : {}),
        ...(people.length > 0 ? { people } : {}),
        ...(title ? { title } : {}),
      }
      const result =
        mode === 'now'
          ? await startActivity(body)
          : await addActivity({ ...body, ...activityTimes(mode, times) })
      rememberWhenMode(activityType, mode, storage)
      if (comment.trim() && result.data?.id) {
        try {
          await addEntityComment('activity', result.data.id, comment.trim())
        } catch {
          // Activity was created successfully; comment save failed silently
        }
      }
      return result
    },
    onError: (err: Error) => {
      setError(err.message)
      setSuccess(undefined)
    },
    onSuccess: (result, mode) => {
      queryClient.invalidateQueries({ queryKey: ['dayview-activities'] })
      queryClient.invalidateQueries({ queryKey: ['recent-activities'] })
      queryClient.invalidateQueries({ queryKey: ['activityTypeDefinitions'] })
      queryClient.invalidateQueries({ queryKey: ['activityTypeCatalog'] })
      if (mode === 'now') void invalidateRunningViews(queryClient)
      const id = result.data?.id
      setSuccess(
        mode === 'now'
          ? { text: 'Timer started.' }
          : { text: 'Activity added.', ...(id ? { href: `/detail/activity/${id}` } : {}) },
      )
      resetForm()
    },
  })

  const submit = () => {
    if (!activityType) {
      setTypeMissing(true)
      document.getElementById(TYPE_INPUT_ID)?.focus()
      return
    }
    if (missingTime(when, times)) {
      setError(when === 'moment' ? 'Enter the time first.' : 'Enter the start and the end first.')
      return
    }
    if (when === 'earlier' && endsBeforeStart(times.start, times.end)) return
    setError('')
    if (timer) startWithTimer(timer)
    else mutation.mutate(when)
  }

  return (
    <div class="add-form">
      {success && <SuccessBox success={success} />}
      {error && <div class="add-error">{error}</div>}
      <ActiveTimerPlayer />

      <ActivityTypeField
        activityType={activityType}
        catalogEntries={catalogEntries}
        missing={typeMissing}
        onPick={pickType}
        typeDefs={typeDefs}
        typeDefsLoaded={typeDefsQuery.isSuccess}
      />

      <WhenControl mode={when} onChange={chooseWhen} />
      <WhenFields mode={when} times={times} onChange={changeTimes} />
      <TimerChips choices={timers} selected={timer?.id} onPick={setTimerId} />

      <div class="form-field">
        <label for="add-activity-title">Title</label>
        <input
          id="add-activity-title"
          type="text"
          value={title}
          onInput={(e) => setTitle((e.target as HTMLInputElement).value)}
          placeholder={activityType === 'exercise' ? 'e.g. Morning run' : 'Optional title'}
        />
      </div>

      <div class="form-field">
        <label for="add-activity-with">With</label>
        <WithPicker id="add-activity-with" value={people} onChange={setPeople} />
      </div>

      {dataFields.map((field) => (
        <SchemaFieldInput
          key={field.name}
          field={field}
          value={structuredData[field.name] ?? ''}
          onChange={(v) => setStructuredData((prev) => ({ ...prev, [field.name]: v }))}
        />
      ))}

      {activityType === 'strength_training' && (
        <p class="form-hint add-strength-link">
          Logging a workout? <a href="/strength/workouts">Use the strength session page</a>
        </p>
      )}

      {dataLists.map((field) => (
        <div class="form-field" key={field.name}>
          <label>{fieldLabel(field)}</label>
          <ListFieldEditor
            field={field}
            idPrefix={`data-${field.name}`}
            activityType={activityType || undefined}
            rows={listData[field.name] ?? []}
            onChange={(rows) => setListData((prev) => ({ ...prev, [field.name]: rows }))}
          />
        </div>
      ))}

      <div class="form-field">
        <label for="add-activity-notes">Notes</label>
        <textarea
          id="add-activity-notes"
          value={notes}
          onInput={(e) => setNotes((e.target as HTMLTextAreaElement).value)}
          placeholder={
            showExerciseNotesHint ? 'e.g. Bench press: 10x80, 8x85\nSquat: 5x100' : 'Optional notes'
          }
          rows={3}
        />
        {showExerciseNotesHint && (
          <span class="form-hint">For workouts: "Exercise: reps x weight" per line</span>
        )}
      </div>

      {!timer && (
        <CommentField
          open={commentOpen}
          value={comment}
          onOpen={() => setCommentOpen(true)}
          onChange={setComment}
        />
      )}

      <button class="btn-primary add-submit" onClick={submit} disabled={mutation.isPending} type="button">
        {submitLabel(mutation.isPending ? (mutation.variables ?? when) : when, mutation.isPending)}
      </button>

      <ImportLine />
    </div>
  )
}

interface MetricUnitProps {
  catalogEntry: MetricCatalogEntry | undefined
  customMetrics: CustomMetricDefinition[]
  metric: string
  onChange: (unit: string) => void
  unit: string | undefined
}

const MetricUnit = ({ catalogEntry, customMetrics, metric, onChange, unit }: MetricUnitProps) => {
  const options = catalogEntry ? catalogUnitOptions(catalogEntry) : []
  if (options.length === 1) return <span class="value-unit">{options[0]}</span>
  if (options.length > 1) {
    return (
      <select
        aria-label="Unit"
        value={unit}
        onChange={(e) => onChange((e.target as HTMLSelectElement).value)}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    )
  }
  const plainUnit = metric ? plainMetricUnit(metric, customMetrics) : undefined
  return plainUnit ? <span class="value-unit">{plainUnit}</span> : null
}

const AddMetricForm = ({
  initialMetric,
  prefill,
}: {
  initialMetric: string | undefined
  prefill: string | undefined
}) => {
  const queryClient = useQueryClient()
  const [metric, setMetric] = useState(initialMetric ?? '')
  const [value, setValue] = useState('')
  const [unitChoice, setUnitChoice] = useState<{ metric: string; unit: string }>()
  useHeldPage(metric !== (initialMetric ?? ''))
  const [time, setTime] = useState(() => initialTimes(prefill, new Date()).moment)
  const [comment, setComment] = useState('')
  const [commentOpen, setCommentOpen] = useState(false)
  const [success, setSuccess] = useState<Success>()
  const [error, setError] = useState('')

  const { data: customMetrics } = useQuery({
    queryFn: fetchCustomMetrics,
    queryKey: ['customMetrics'],
    staleTime: 5 * 60 * 1000,
  })
  const { data: metricCatalog } = useQuery({
    queryFn: fetchMetricCatalog,
    queryKey: ['metricCatalog'],
    staleTime: 30 * 60 * 1000,
  })
  const catalogEntries = metricCatalog?.entries ?? []
  const catalogEntry = catalogEntries.find((entry) => entry.name === metric)
  const unit = chosenCatalogUnit(metric, catalogEntry, unitChoice)

  const mutation = useMutation({
    mutationFn: async () => {
      const metricTimeISO = new Date(time).toISOString()
      const result = await addMetric({
        metric,
        time: metricTimeISO,
        ...(unit ? { unit } : {}),
        value: parseFloat(value),
      })
      if (comment.trim() && result.entity_id) {
        try {
          await addEntityComment('metric', result.entity_id, comment.trim())
        } catch {
          // Metric was recorded successfully; comment save failed silently
        }
      }
      return result
    },
    onError: (err: Error) => {
      setError(apiErrorMessage(err, err.message))
      setSuccess(undefined)
    },
    onSuccess: (result) => {
      if (catalogEntry) {
        void queryClient.invalidateQueries({ queryKey: ['customMetrics'] })
        void queryClient.invalidateQueries({ queryKey: ['metricCatalog'] })
      }
      const label = metricLabel(result.metric ?? metric, customMetrics ?? [], catalogEntries)
      setSuccess({
        text: `Metric "${label}" recorded: ${result.value} ${result.unit ?? ''}`.trimEnd(),
        ...(result.entity_id ? { href: `/detail/metric/${result.entity_id}` } : {}),
      })
      setError('')
      setValue('')
      setComment('')
      setCommentOpen(false)
      setTime(initialTimes(undefined, new Date()).moment)
    },
  })

  return (
    <div class="add-form">
      {success && <SuccessBox success={success} />}
      {error && <div class="add-error">{error}</div>}

      <div class="form-field">
        <label>Metric</label>
        <MetricPicker value={metric} onChange={setMetric} placeholder="Select a metric..." includeCatalog />
      </div>

      <div class="form-row">
        <div class="form-field">
          <label>Value</label>
          <div class="value-with-unit">
            <input
              type="number"
              step="any"
              value={value}
              onInput={(e) => setValue((e.target as HTMLInputElement).value)}
              placeholder="e.g. 72.5"
            />
            <MetricUnit
              catalogEntry={catalogEntry}
              customMetrics={customMetrics ?? []}
              metric={metric}
              onChange={(chosen) => setUnitChoice({ metric, unit: chosen })}
              unit={unit}
            />
          </div>
        </div>
        <div class="form-field">
          <label>Time</label>
          <input
            type="datetime-local"
            value={time}
            onInput={(e) => setTime((e.target as HTMLInputElement).value)}
          />
        </div>
      </div>

      <CommentField
        open={commentOpen}
        value={comment}
        onOpen={() => setCommentOpen(true)}
        onChange={setComment}
      />

      <div class="add-form-actions">
        <button
          class="btn-primary"
          onClick={() => {
            if (!metric || !value) {
              setSuccess(undefined)
              setError(metric ? 'Enter a value first.' : 'Choose a metric first.')
              return
            }
            mutation.mutate()
          }}
          disabled={mutation.isPending}
          type="button"
        >
          {mutation.isPending ? 'Adding...' : 'Add Metric'}
        </button>
      </div>
    </div>
  )
}

export const AddData = () => {
  const { query } = useLocation()
  // Read once on mount: `?tab=` picks the initial tab, `?time=` seeds the
  // time fields and `?metric=` the metric form's metric. Later edits to the
  // form must not be clobbered by the URL.
  const [prefill] = useState(() => query.time)
  const [initialMetric] = useState(() => (query.tab === 'metric' ? query.metric : undefined))
  const [activeTab, setActiveTab] = useState<Tab>(() => (query.tab === 'metric' ? 'metric' : 'activity'))

  return (
    <div class="page page--narrow add-data-page">
      <div class="add-data-header">
        <h1>Add Data</h1>
      </div>

      <div class="add-data-tabs">
        <button
          class={`add-data-tab ${activeTab === 'activity' ? 'active' : ''}`}
          onClick={() => setActiveTab('activity')}
          type="button"
        >
          Activity
        </button>
        <button
          class={`add-data-tab ${activeTab === 'metric' ? 'active' : ''}`}
          onClick={() => setActiveTab('metric')}
          type="button"
        >
          Metric
        </button>
      </div>

      {activeTab === 'activity' && (
        <>
          <RunningActivities />
          <AddActivityForm prefill={prefill} />
        </>
      )}
      {activeTab === 'metric' && <AddMetricForm initialMetric={initialMetric} prefill={prefill} />}
    </div>
  )
}
