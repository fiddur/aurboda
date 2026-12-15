import type { ImpactDimensionOption, ImpactFilter } from '@aurboda/api-spec'

import { IMPACT_FIELD_DIMENSION_PREFIX } from '@aurboda/api-spec'
import { useEffect, useState } from 'preact/hooks'

import { impactPeriodLabel } from './occurrences'
import {
  describeFilterCount,
  formatFieldGroups,
  formatLimits,
  isFilterKeyOn,
  parseFieldGroupsInput,
  parseLimitsInput,
  toggleFilterKey,
} from './slicing'
import { IMPACT_PERIOD_DAY_OPTIONS } from './urlState'

const MAX_COLLAPSED_CHIPS = 8

type LimitsKind = 'duration' | 'time_of_day'

const LIMITS_UNIT: Record<LimitsKind, string> = { duration: 'min', time_of_day: 'hour' }

const isLimitsKind = (dimension: string): dimension is LimitsKind =>
  dimension === 'duration' || dimension === 'time_of_day'

type Parsed<T> = { value: T } | { error: string }

/** A text input that commits a parsed value on blur and Enter, and shows why the text does not parse. */
function CommitInput<T>({
  label,
  value,
  format,
  parse,
  onChange,
  inputMode,
  placeholder,
}: {
  label: string
  value: T
  format: (value: T) => string
  parse: (text: string) => Parsed<T>
  onChange: (value: T) => void
  inputMode?: 'numeric' | 'text'
  placeholder?: string
}) {
  const formatted = format(value)
  const [text, setText] = useState(formatted)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setText(formatted)
    setError(null)
  }, [formatted])

  const commit = () => {
    const parsed = parse(text)
    if ('error' in parsed) {
      setError(parsed.error)
      return
    }
    setError(null)
    if (format(parsed.value) === formatted) setText(formatted)
    else onChange(parsed.value)
  }

  return (
    <label class="limits-input">
      <span class="limits-label">{label}</span>
      <input
        type="text"
        inputMode={inputMode}
        placeholder={placeholder}
        value={text}
        aria-invalid={error !== null}
        onInput={(e) => setText((e.target as HTMLInputElement).value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
      />
      {error && (
        <span class="limits-error" role="alert">
          {error}
        </span>
      )}
    </label>
  )
}

function LimitsInput({
  kind,
  label,
  limits,
  onChange,
}: {
  kind: LimitsKind
  label: string
  limits: readonly number[]
  onChange: (limits: number[]) => void
}) {
  return (
    <CommitInput<readonly number[]>
      label={label}
      value={limits}
      format={formatLimits}
      parse={(text) => {
        const parsed = parseLimitsInput(text, kind)
        return 'error' in parsed ? parsed : { value: parsed.limits }
      }}
      onChange={(value) => onChange([...value])}
      inputMode="numeric"
    />
  )
}

function FieldGroupsInput({
  groups,
  onChange,
}: {
  groups: readonly string[]
  onChange: (groups: string[]) => void
}) {
  return (
    <CommitInput<readonly string[]>
      label="Group by words"
      value={groups}
      format={formatFieldGroups}
      parse={(text) => {
        const parsed = parseFieldGroupsInput(text)
        return 'error' in parsed ? parsed : { value: parsed.groups }
      }}
      onChange={(value) => onChange([...value])}
      placeholder="e.g. flow, yin"
    />
  )
}

interface LimitsProps {
  lengths: readonly number[]
  hours: readonly number[]
  onLengthsChange: (limits: number[]) => void
  onHoursChange: (limits: number[]) => void
}

function DimensionLimits({ kind, label, ...props }: LimitsProps & { kind: LimitsKind; label: string }) {
  return kind === 'duration' ? (
    <LimitsInput kind={kind} label={label} limits={props.lengths} onChange={props.onLengthsChange} />
  ) : (
    <LimitsInput kind={kind} label={label} limits={props.hours} onChange={props.onHoursChange} />
  )
}

function ChipRow({
  option,
  filters,
  onToggle,
  limits,
}: {
  option: ImpactDimensionOption
  filters: readonly ImpactFilter[]
  onToggle: (key: string) => void
  limits: LimitsProps
}) {
  const [expanded, setExpanded] = useState(false)
  const isOn = (key: string) => isFilterKeyOn(filters, option.dimension, key)
  const visible =
    expanded || option.groups.length <= MAX_COLLAPSED_CHIPS
      ? option.groups
      : option.groups.filter((g, i) => i < MAX_COLLAPSED_CHIPS || isOn(g.key))
  const hidden = option.groups.length - visible.length
  return (
    <div class="slicer-dimension">
      <div class="slicer-dimension-label">
        {option.label}
        {isLimitsKind(option.dimension) && (
          <DimensionLimits
            kind={option.dimension}
            label={`limits, ${LIMITS_UNIT[option.dimension]}`}
            {...limits}
          />
        )}
      </div>
      <div class="slicer-chips" role="group" aria-label={option.label}>
        {visible.map((g) => {
          const on = isOn(g.key)
          return (
            <button
              key={g.key}
              type="button"
              class="slicer-chip"
              aria-pressed={on}
              disabled={!on && g.occurrences === 0}
              onClick={() => onToggle(g.key)}
            >
              {g.label} <span class="chip-count">· {g.occurrences}</span>
            </button>
          )
        })}
        {hidden > 0 && (
          <button type="button" class="slicer-more" onClick={() => setExpanded(true)}>
            Show {hidden} more
          </button>
        )}
        {option.omitted_groups > 0 && (
          <span class="slicer-omitted">
            and {option.omitted_groups} more {option.omitted_groups === 1 ? 'value' : 'values'} with fewer
            sessions
          </span>
        )}
      </div>
    </div>
  )
}

interface PeriodProps {
  /** null follows the table's period. */
  impactDays: number | null
  tableDays: number
  onImpactDaysChange: (days: number | null) => void
}

function ImpactPeriodSelect({ impactDays, tableDays, onImpactDaysChange }: PeriodProps) {
  return (
    <label class="slicer-breakdown">
      Period{' '}
      <select
        class="period-select"
        value={impactDays ?? ''}
        onChange={(e) => {
          const value = (e.target as HTMLSelectElement).value
          onImpactDaysChange(value === '' ? null : parseInt(value, 10))
        }}
      >
        <option value="">Same as the table ({tableDays} days)</option>
        {IMPACT_PERIOD_DAY_OPTIONS.map((days) => (
          <option key={days} value={days}>
            {impactPeriodLabel(days)}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Period, Break down by and Filter sessions for the selected row, drawn from the dimensions the server lists. */
export function ImpactSlicer({
  dimensions,
  breakdown,
  fieldGroups,
  filters,
  occurrences,
  totalOccurrences,
  onBreakdownChange,
  onFieldGroupsChange,
  onFiltersChange,
  impactDays,
  tableDays,
  onImpactDaysChange,
  ...limits
}: LimitsProps &
  PeriodProps & {
    dimensions: readonly ImpactDimensionOption[] | undefined
    breakdown: string
    fieldGroups: readonly string[]
    filters: readonly ImpactFilter[]
    occurrences: number
    totalOccurrences: number
    onBreakdownChange: (dimension: string) => void
    onFieldGroupsChange: (groups: string[]) => void
    onFiltersChange: (filters: ImpactFilter[]) => void
  }) {
  const [open, setOpen] = useState(filters.length > 0)
  const listed = dimensions ?? []
  const unlisted = breakdown !== '' && !listed.some((d) => d.dimension === breakdown)
  return (
    <div class="impact-slicer">
      <div class="slicer-row">
        <ImpactPeriodSelect
          impactDays={impactDays}
          tableDays={tableDays}
          onImpactDaysChange={onImpactDaysChange}
        />
        <label class="slicer-breakdown">
          Break down by{' '}
          <select
            class="period-select"
            value={breakdown}
            onChange={(e) => onBreakdownChange((e.target as HTMLSelectElement).value)}
          >
            <option value="">None</option>
            {listed.map((d) => (
              <option key={d.dimension} value={d.dimension}>
                {d.label}
              </option>
            ))}
            {unlisted && <option value={breakdown}>{breakdown}</option>}
          </select>
        </label>
        {isLimitsKind(breakdown) && (
          <DimensionLimits
            kind={breakdown}
            label={breakdown === 'duration' ? 'Length limits (min)' : 'Time of day limits (hour)'}
            {...limits}
          />
        )}
        {breakdown.startsWith(IMPACT_FIELD_DIMENSION_PREFIX) && (
          <FieldGroupsInput groups={fieldGroups} onChange={onFieldGroupsChange} />
        )}
      </div>
      <details
        class="slicer-filters"
        open={open}
        onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
      >
        <summary>
          Filter sessions{filters.length > 0 && ` (${filters.length} active)`}
          <span class="slicer-count"> · {describeFilterCount(occurrences, totalOccurrences)}</span>
          {filters.length > 0 && (
            <button
              type="button"
              class="slicer-clear"
              onClick={(e) => {
                e.preventDefault()
                onFiltersChange([])
              }}
            >
              Clear filters
            </button>
          )}
        </summary>
        {listed.map((option) => (
          <ChipRow
            key={option.dimension}
            option={option}
            filters={filters}
            limits={limits}
            onToggle={(key) => onFiltersChange(toggleFilterKey(filters, option.dimension, key))}
          />
        ))}
      </details>
      {occurrences === 0 && totalOccurrences > 0 && (
        <p class="slicer-empty">No sessions match these filters.</p>
      )}
    </div>
  )
}
