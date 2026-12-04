import type {
  ContinuousCorrelationData,
  CorrelationSelector,
  CorrelationSelectorsData,
  EventOutcome,
  GenericCorrelationData,
  GroupComparison,
  LagExposureResultData,
} from '@aurboda/api-spec'

import { batch, signal } from '@preact/signals'
import { useQuery } from '@tanstack/react-query'

import { SelectorPicker } from '../../components/SelectorPicker'
import {
  apiErrorMessage,
  fetchContinuousCorrelation,
  fetchCorrelationSelectors,
  fetchGenericCorrelation,
} from '../../state/api'
import { CHART_PRIMARY, CORRELATION_COLORS } from '../../theme'
import { correlationErrorText } from './correlationError'
import { comparisonsNote, SIGNIFICANCE_LEVEL } from './effects'
import { eventTriggerLabel, toTriggerCondition } from './eventTrigger'
import { describeCompleteness, fiveNumberSummary, linearRegression, selectorAxisLabel } from './exploreCharts'
import {
  describeCorrelationStrength,
  describeEffectSize,
  eventOutcomeLooksContinuous,
  MODE_HELP,
  sampleCaution,
  TOOLTIPS,
} from './exploreGuidance'
import {
  DEFAULT_EXPLORE_STATE,
  type Denominator,
  defaultDenominator,
  type EventOutcomeSource,
  type ExploreMode,
  type ExploreState,
  isExploreRunnable,
  type NutritionCompleteness,
} from './urlState'

const initial = DEFAULT_EXPLORE_STATE
const mode = signal<ExploreMode>(initial.mode)
const triggerSelector = signal<CorrelationSelector>(initial.trigger)
const outcomeSelector = signal<CorrelationSelector>(initial.outcome)
const eventOutcomeSource = signal<EventOutcomeSource>(initial.outcomeSource)
const eventOutcomeValue = signal(initial.outcomeValue)
const lagWindowsInput = signal(initial.lags)
const lagDaysInput = signal(initial.lagDays)
const collapseGapDays = signal(initial.gap)
// Continuous mode: drop nutrition days lacking real macros (flag-only) when set.
const nutritionCompleteness = signal<NutritionCompleteness>(initial.nutrition)
const denominator = signal<Denominator>(initial.denominator)
const periodStart = signal(initial.start)
const periodEnd = signal(initial.end)
const periodDays = signal(initial.days)
// Event mode, time with people: "at least N minutes" a day (blank: any time).
const peopleMinMinutes = signal(initial.minMinutes)
// Bumped on each Run to trigger the query.
const runToken = signal(0)

// Trigger kinds offered in the picker (event mode has no metric trigger). The
// legacy 'tag' kind is intentionally omitted — tags were merged into activities,
// so 'activity' already matches them (and its picker autocompletes every
// activity_type). The backend still accepts 'tag' for older callers.
const EVENT_TRIGGER_KINDS: CorrelationSelector['kind'][] = [
  'activity',
  'nutrition',
  'productivity_category',
  'productivity_app',
  'people',
  'sensitivity',
]

// Every selector kind (continuous mode allows a metric on either side too).
const ALL_SELECTOR_KINDS: CorrelationSelector['kind'][] = ['metric', ...EVENT_TRIGGER_KINDS]

/** Switch mode, clamping the trigger to a kind valid in the new mode. */
const setMode = (next: ExploreMode) => {
  mode.value = next
  if (next === 'event' && !EVENT_TRIGGER_KINDS.includes(triggerSelector.value.kind)) {
    triggerSelector.value = { kind: 'activity', pattern: '' }
  }
}

/**
 * Switch the event-outcome source, picking a sensible denominator default:
 * presence-only metrics (rows only on "bad" days) need the whole-regime
 * denominator, otherwise the known-day set collapses to the onsets themselves
 * and the base-rate comparison is meaningless. Tags are fully known, so 'known'.
 */
const setEventOutcomeSource = (next: EventOutcomeSource) => {
  eventOutcomeSource.value = next
  denominator.value = defaultDenominator(next)
}

export const exploreState = (): ExploreState => ({
  days: periodDays.value,
  denominator: denominator.value,
  end: periodEnd.value,
  gap: collapseGapDays.value,
  lagDays: lagDaysInput.value,
  lags: lagWindowsInput.value,
  minMinutes: peopleMinMinutes.value,
  mode: mode.value,
  nutrition: nutritionCompleteness.value,
  outcome: outcomeSelector.value,
  outcomeSource: eventOutcomeSource.value,
  outcomeValue: eventOutcomeValue.value,
  start: periodStart.value,
  trigger: triggerSelector.value,
})

/** Sets the form from a (URL-given) state, and runs it when it is complete. */
export const applyExploreState = (state: ExploreState) => {
  batch(() => {
    triggerSelector.value = state.trigger
    setMode(state.mode)
    outcomeSelector.value = state.outcome
    eventOutcomeSource.value = state.outcomeSource
    eventOutcomeValue.value = state.outcomeValue
    lagWindowsInput.value = state.lags
    peopleMinMinutes.value = state.minMinutes
    lagDaysInput.value = state.lagDays
    collapseGapDays.value = state.gap
    nutritionCompleteness.value = state.nutrition
    denominator.value = state.denominator
    periodStart.value = state.start
    periodEnd.value = state.end
    periodDays.value = state.days
    if (isExploreRunnable(exploreState())) runToken.value += 1
  })
}

const parseLagWindows = (raw: string): string[] =>
  raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

const fmt = (value: number | null | undefined, digits = 2): string =>
  value === null || value === undefined ? '—' : value.toFixed(digits)

const fmtPct = (value: number | null | undefined): string =>
  value === null || value === undefined ? '—' : `${(value * 100).toFixed(0)}%`

const fmtP = (value: number | null | undefined): string =>
  value === null || value === undefined ? '—' : value < 0.001 ? '<0.001' : value.toFixed(3)

/** Whether the current event-mode form would misuse a continuous outcome. */
const outcomeLooksContinuous = (): boolean =>
  eventOutcomeLooksContinuous(mode.value, eventOutcomeSource.value, eventOutcomeValue.value)

const resetPeriodToLastYear = () => {
  periodStart.value = ''
  periodEnd.value = ''
  periodDays.value = 365
}

const applyContinuousPreset = (trigger: CorrelationSelector, metric: string, lagDays: number) => {
  setMode('continuous')
  triggerSelector.value = trigger
  outcomeSelector.value = { kind: 'metric', metric }
  lagDaysInput.value = lagDays
  resetPeriodToLastYear()
}

/** Worked examples that teach the modes by populating the whole form. */
const PRESETS: { label: string; apply: () => void }[] = [
  {
    apply: () => applyContinuousPreset({ kind: 'nutrition', nutrient: 'carbs' }, 'sleep_score', 1),
    label: 'Carbs → sleep score (Continuous)',
  },
  {
    apply: () => applyContinuousPreset({ kind: 'activity', pattern: 'alcohol' }, 'sleep_score', 1),
    label: 'Alcohol → sleep score (Continuous)',
  },
  {
    apply: () => applyContinuousPreset({ kind: 'activity', pattern: 'run' }, 'hrv_rmssd', 1),
    label: 'Running → next-day HRV (Continuous)',
  },
  {
    apply: () => {
      setMode('event')
      triggerSelector.value = { kind: 'activity', pattern: 'alcohol' }
      setEventOutcomeSource('tag')
      eventOutcomeValue.value = 'headache'
      lagWindowsInput.value = '24h,48h'
      collapseGapDays.value = 3
      resetPeriodToLastYear()
    },
    label: 'Alcohol → headache onset (Event)',
  },
]

const buildRequest = () => {
  if (mode.value === 'event') {
    const triggerCondition = toTriggerCondition(triggerSelector.value, peopleMinMinutes.value)
    const outcome: EventOutcome =
      eventOutcomeSource.value === 'metric'
        ? { metric: eventOutcomeValue.value, source: 'metric', type: 'event' }
        : { pattern: eventOutcomeValue.value, source: 'tag', type: 'event' }
    return { outcome, triggerCondition }
  }
  return null
}

function RrBars({ perLag }: { perLag: LagExposureResultData[] }) {
  const items = perLag.filter((l) => l.relative_risk !== null)
  if (items.length === 0) return null
  const w = 340
  const h = 200
  const pad = { bottom: 26, left: 40, right: 12, top: 16 }
  const maxRr = Math.max(2, ...items.map((l) => l.ci_high ?? l.relative_risk!))
  const sy = (v: number) => h - pad.bottom - (v / maxRr) * (h - pad.top - pad.bottom)
  const band = (w - pad.left - pad.right) / items.length

  return (
    <svg width={w} height={h} class="rr-bars">
      <text x={pad.left} y={pad.top - 4} class="axis-label">
        Relative risk (95% CI)
      </text>
      {/* RR=1 reference line — no effect / base rate */}
      <line
        x1={pad.left}
        y1={sy(1)}
        x2={w - pad.right}
        y2={sy(1)}
        stroke="var(--neutral-l60)"
        stroke-dasharray="4 3"
      />
      <text x={w - pad.right} y={sy(1) - 3} text-anchor="end" class="axis-label">
        RR=1
      </text>
      {items.map((l, i) => {
        const cx = pad.left + band * (i + 0.5)
        const sig = l.p_value_adjusted < SIGNIFICANCE_LEVEL
        return (
          <g>
            {l.ci_low !== null && l.ci_high !== null && (
              <line x1={cx} y1={sy(l.ci_low)} x2={cx} y2={sy(l.ci_high)} stroke="var(--neutral-l33)" />
            )}
            <circle
              cx={cx}
              cy={sy(l.relative_risk!)}
              r={4}
              fill={sig ? CORRELATION_COLORS.significant : CHART_PRIMARY}
            />
            <text x={cx} y={h - 10} text-anchor="middle" class="axis-label">
              {l.lag}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

function EventOutcomeResults({ data, triggerLabel }: { data: GenericCorrelationData; triggerLabel: string }) {
  const eo = data.event_outcome
  if (!eo) return <p class="explore-empty">No event-outcome result.</p>

  const significant = (lag: LagExposureResultData) => lag.p_value_adjusted < SIGNIFICANCE_LEVEL
  const note = comparisonsNote(eo.comparisons)

  return (
    <div class="explore-results">
      <p class="explore-trigger-label">
        Trigger: <strong>{triggerLabel}</strong>
      </p>
      <p class="explore-summary">
        {eo.onsets} onsets (from {eo.outcome_days} event days) · {eo.trigger_days} trigger days ·{' '}
        {eo.known_days} known days · denominator: {eo.denominator}
      </p>
      <div class="table-container">
        <table class="correlations-table">
          <thead>
            <tr>
              <th>Lag</th>
              <th>P(trigger | onset)</th>
              <th>Base rate</th>
              <th>Rel. risk (95% CI)</th>
              <th>p</th>
              <th title="Adjusted for the lags compared (Benjamini–Hochberg)">Adj. p</th>
              <th>Onsets exposed</th>
            </tr>
          </thead>
          <tbody>
            {eo.per_lag.map((lag) => (
              <tr class={significant(lag) ? 'sig-row' : ''}>
                <td>{lag.lag}</td>
                <td>
                  <strong>{fmtPct(lag.reverse_conditional)}</strong>
                </td>
                <td>{fmtPct(lag.base_rate)}</td>
                <td>
                  {fmt(lag.relative_risk)}
                  {lag.ci_low !== null && lag.ci_high !== null && (
                    <span class="ci">
                      {' '}
                      ({fmt(lag.ci_low)}–{fmt(lag.ci_high)})
                    </span>
                  )}
                </td>
                <td>
                  {fmt(lag.p_value, 3)}
                  <span class="test-tag"> {lag.test === 'fisher' ? 'F' : 'χ²'}</span>
                </td>
                <td>{fmt(lag.p_value_adjusted, 3)}</td>
                <td>
                  {lag.onsets_exposed}/{lag.onsets}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {note && <p class="comparisons-note">{note}</p>}
      <RrBars perLag={eo.per_lag} />
    </div>
  )
}

function GroupComparisonPanel({ gc }: { gc: GroupComparison }) {
  const better =
    gc.difference === null ? '' : gc.difference > 0 ? 'higher when present' : 'lower when present'
  return (
    <div class="group-comparison">
      <p class="explore-verdict">
        With trigger: <strong>{fmt(gc.mean_with, 1)}</strong> (n={gc.n_with}) · Without:{' '}
        <strong>{fmt(gc.mean_without, 1)}</strong> (n={gc.n_without}) · Difference{' '}
        <strong>
          {gc.difference !== null && gc.difference > 0 ? '+' : ''}
          {fmt(gc.difference, 1)}
        </strong>{' '}
        {better}
      </p>
      <p class="explore-verdict-sub">
        Effect size: {describeEffectSize(gc.cohens_d)} (Cohen's d {fmt(gc.cohens_d)})
        {gc.welch && <> · Welch t-test p={fmtP(gc.welch.p_value)}</>}
        {gc.mann_whitney && <> · Mann–Whitney p={fmtP(gc.mann_whitney.p_value)}</>}
      </p>
    </div>
  )
}

const CHART_W = 340
const CHART_H = 240
const CHART_PAD = { bottom: 38, left: 46, right: 12, top: 14 }

function AxisLabels({ x, y }: { x: string; y: string }) {
  const midX = (CHART_PAD.left + (CHART_W - CHART_PAD.right)) / 2
  const midY = (CHART_PAD.top + (CHART_H - CHART_PAD.bottom)) / 2
  return (
    <>
      <text x={midX} y={CHART_H - 4} text-anchor="middle" class="axis-label">
        {x}
      </text>
      <text x={12} y={midY} text-anchor="middle" class="axis-label" transform={`rotate(-90 12 ${midY})`}>
        {y}
      </text>
    </>
  )
}

interface ContinuousProps {
  data: ContinuousCorrelationData
  selectors: CorrelationSelectorsData | undefined
}

function ScatterPlot({ data, selectors }: ContinuousProps) {
  const points = data.series
  const xs = points.map((p) => p.trigger)
  const ys = points.map((p) => p.outcome)
  const xMin = Math.min(...xs)
  const xMax = Math.max(...xs)
  const yMin = Math.min(...ys)
  const yMax = Math.max(...ys)
  const sx = (x: number) =>
    CHART_PAD.left + ((x - xMin) / (xMax - xMin || 1)) * (CHART_W - CHART_PAD.left - CHART_PAD.right)
  const sy = (y: number) =>
    CHART_H -
    CHART_PAD.bottom -
    ((y - yMin) / (yMax - yMin || 1)) * (CHART_H - CHART_PAD.top - CHART_PAD.bottom)
  const reg = linearRegression(xs, ys)

  return (
    <svg width={CHART_W} height={CHART_H} class="scatter">
      <line
        x1={CHART_PAD.left}
        y1={CHART_H - CHART_PAD.bottom}
        x2={CHART_W - CHART_PAD.right}
        y2={CHART_H - CHART_PAD.bottom}
        stroke="var(--neutral-l80)"
      />
      <line
        x1={CHART_PAD.left}
        y1={CHART_PAD.top}
        x2={CHART_PAD.left}
        y2={CHART_H - CHART_PAD.bottom}
        stroke="var(--neutral-l80)"
      />
      {points.map((p) => (
        <circle cx={sx(p.trigger)} cy={sy(p.outcome)} r={3} fill={CHART_PRIMARY} opacity={0.45} />
      ))}
      {reg && (
        <line
          x1={sx(xMin)}
          y1={sy(reg.slope * xMin + reg.intercept)}
          x2={sx(xMax)}
          y2={sy(reg.slope * xMax + reg.intercept)}
          stroke={CORRELATION_COLORS.regression}
          stroke-width={2}
        />
      )}
      <text x={CHART_PAD.left + 6} y={CHART_PAD.top + 10} class="plot-annot">
        r={fmt(data.pearson)} · ρ={fmt(data.spearman)} · n={data.n} · p={fmtP(data.pearson_p)}
      </text>
      <AxisLabels
        x={selectorAxisLabel(data.trigger, selectors)}
        y={selectorAxisLabel(data.outcome, selectors)}
      />
    </svg>
  )
}

function BoxPlot({ data, selectors }: ContinuousProps) {
  const withVals = data.series.filter((p) => p.trigger > 0).map((p) => p.outcome)
  const withoutVals = data.series.filter((p) => p.trigger === 0).map((p) => p.outcome)
  const absent = fiveNumberSummary(withoutVals)
  const present = fiveNumberSummary(withVals)
  if (!absent || !present) return null
  const all = [...withVals, ...withoutVals]
  const yMin = Math.min(...all)
  const yMax = Math.max(...all)
  const sy = (y: number) =>
    CHART_H -
    CHART_PAD.bottom -
    ((y - yMin) / (yMax - yMin || 1)) * (CHART_H - CHART_PAD.top - CHART_PAD.bottom)
  const gc = data.group_comparison
  const boxes = [
    {
      color: CORRELATION_COLORS.absent,
      label: `Absent (n=${gc?.n_without ?? withoutVals.length})`,
      s: absent,
      x: CHART_W * 0.34,
    },
    {
      color: CHART_PRIMARY,
      label: `Present (n=${gc?.n_with ?? withVals.length})`,
      s: present,
      x: CHART_W * 0.68,
    },
  ]
  const bw = 46

  return (
    <svg width={CHART_W} height={CHART_H} class="boxplot">
      <line
        x1={CHART_PAD.left}
        y1={CHART_PAD.top}
        x2={CHART_PAD.left}
        y2={CHART_H - CHART_PAD.bottom}
        stroke="var(--neutral-l80)"
      />
      {boxes.map((g) => (
        <g>
          <line x1={g.x} y1={sy(g.s.min)} x2={g.x} y2={sy(g.s.max)} stroke={g.color} />
          <rect
            x={g.x - bw / 2}
            y={sy(g.s.q3)}
            width={bw}
            height={Math.max(1, sy(g.s.q1) - sy(g.s.q3))}
            fill={g.color}
            opacity={0.25}
            stroke={g.color}
          />
          <line
            x1={g.x - bw / 2}
            y1={sy(g.s.median)}
            x2={g.x + bw / 2}
            y2={sy(g.s.median)}
            stroke={g.color}
            stroke-width={2}
          />
          <text x={g.x} y={CHART_H - 22} text-anchor="middle" class="axis-label">
            {g.label}
          </text>
        </g>
      ))}
      <AxisLabels x="trigger present?" y={selectorAxisLabel(data.outcome, selectors)} />
    </svg>
  )
}

function ContinuousResults({ data, selectors }: ContinuousProps) {
  const gc = data.group_comparison
  // A Pearson r on a binary/presence trigger is misleading, so when the trigger
  // is binary the group comparison is the headline rather than the correlation.
  const showGroupAsHeadline = gc !== null && gc.trigger_is_binary
  const caution = sampleCaution(data.n)
  const completeness = describeCompleteness(data.n_complete, data.trigger, data.outcome)

  return (
    <div class="explore-results">
      <p class="explore-summary">
        n={data.n}
        {completeness && ` (${completeness})`} · Pearson r=
        {fmt(data.pearson)} · Spearman ρ={fmt(data.spearman)} · lag {data.lag_days}d
      </p>
      {!showGroupAsHeadline && (
        <p class="explore-verdict">{describeCorrelationStrength(data.pearson)} correlation</p>
      )}
      {gc && (
        <>
          {showGroupAsHeadline && (
            <p class="explore-help">
              The trigger is binary, so a correlation coefficient is misleading — compare the groups instead:
            </p>
          )}
          <GroupComparisonPanel gc={gc} />
        </>
      )}
      {/* Shown in both modes: a small-n caution matters most for a present-vs-absent split. */}
      {caution && <p class="explore-verdict explore-caution">⚠ {caution}</p>}
      {showGroupAsHeadline ? (
        <BoxPlot data={data} selectors={selectors} />
      ) : (
        <ScatterPlot data={data} selectors={selectors} />
      )}
    </div>
  )
}

type ExploreResult =
  | { kind: 'event'; data: GenericCorrelationData; trigger: CorrelationSelector; minMinutes: string }
  | { kind: 'continuous'; data: ContinuousCorrelationData }

/** Run the active-mode correlation request. Extracted to keep ExploreTab simple. */
const runExplore = async (): Promise<ExploreResult> => {
  const period = {
    period_days: periodStart.value ? undefined : periodDays.value,
    period_end: periodEnd.value || undefined,
    period_start: periodStart.value || undefined,
  }
  if (mode.value === 'event') {
    const built = buildRequest()!
    const data = await fetchGenericCorrelation({
      ...period,
      denominator: denominator.value,
      lag_windows: parseLagWindows(lagWindowsInput.value),
      outcome: { ...built.outcome, collapse_gap_days: collapseGapDays.value },
      triggers: [built.triggerCondition],
    })
    return { data, kind: 'event', minMinutes: peopleMinMinutes.value, trigger: triggerSelector.value }
  }
  const data = await fetchContinuousCorrelation({
    ...period,
    lag_days: lagDaysInput.value,
    nutrition_completeness: nutritionCompleteness.value,
    outcome: outcomeSelector.value,
    trigger: triggerSelector.value,
  })
  return { kind: 'continuous', data }
}

/** Continuous mode: is either side a nutrition dimension (so completeness applies)? */
const continuousHasNutrition = (): boolean =>
  triggerSelector.value.kind === 'nutrition' || outcomeSelector.value.kind === 'nutrition'

// eslint-disable-next-line complexity -- form render branches on mode/selector kind
export function ExploreTab() {
  const selectorsQuery = useQuery({
    queryFn: fetchCorrelationSelectors,
    queryKey: ['correlationSelectors'],
    staleTime: 5 * 60 * 1000,
  })

  const resultQuery = useQuery({
    enabled: runToken.value > 0,
    queryFn: runExplore,
    queryKey: ['exploreCorrelation', runToken.value],
    staleTime: 5 * 60 * 1000,
  })

  const result = resultQuery.data
  const selectors = selectorsQuery.data

  return (
    <div class="explore-tab">
      <p class="intro-text">
        Explore how any trigger relates to any outcome. <strong>Event onset</strong> mode is for presence-only
        outcomes (e.g. headache) — it collapses multi-day flares into onsets and corrects for how often a
        trigger occurs, reporting P(recent trigger | onset) beside the base rate. <strong>Continuous</strong>{' '}
        mode correlates two daily series (e.g. carb intake vs sleep score).
      </p>

      <div class="explore-form">
        <div class="explore-row">
          <label>Presets</label>
          <div class="explore-presets">
            {PRESETS.map((preset) => (
              <button class="explore-preset" onClick={preset.apply}>
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div class="explore-row">
          <label>Mode</label>
          <div class="explore-toggle">
            <button class={mode.value === 'event' ? 'active' : ''} onClick={() => setMode('event')}>
              Event onset
            </button>
            <button class={mode.value === 'continuous' ? 'active' : ''} onClick={() => setMode('continuous')}>
              Continuous
            </button>
          </div>
        </div>
        <p class="explore-help">{MODE_HELP}</p>

        <div class="explore-row">
          <label>Trigger</label>
          <SelectorPicker
            value={triggerSelector.value}
            onChange={(s) => (triggerSelector.value = s)}
            selectors={selectors}
            allowedKinds={mode.value === 'event' ? EVENT_TRIGGER_KINDS : ALL_SELECTOR_KINDS}
          />
        </div>

        {mode.value === 'event' && triggerSelector.value.kind === 'people' && (
          <div class="explore-row">
            <label for="explore-people-min">At least</label>
            <input
              id="explore-people-min"
              type="number"
              min={1}
              class="period-days-input"
              value={peopleMinMinutes.value}
              onInput={(e) => (peopleMinMinutes.value = (e.target as HTMLInputElement).value)}
              placeholder="any"
            />
            <span class="regime-hint">minutes that day (blank: any time with them)</span>
          </div>
        )}

        <div class="explore-row">
          <label>Outcome</label>
          {mode.value === 'event' ? (
            <div class="selector-picker">
              <select
                value={eventOutcomeSource.value}
                onChange={(e) =>
                  setEventOutcomeSource((e.target as HTMLSelectElement).value as EventOutcomeSource)
                }
              >
                <option value="metric">metric</option>
                <option value="tag">activity / tag</option>
              </select>
              <input
                list={eventOutcomeSource.value === 'metric' ? 'metric-options' : 'activity-type-options'}
                placeholder={
                  eventOutcomeSource.value === 'metric' ? 'metric (e.g. headache)' : 'activity_type regex'
                }
                value={eventOutcomeValue.value}
                onInput={(e) => (eventOutcomeValue.value = (e.target as HTMLInputElement).value)}
              />
              <datalist id="metric-options">
                {selectors?.metrics.map((m) => (
                  <option value={m.value}>{m.label}</option>
                ))}
              </datalist>
              <datalist id="activity-type-options">
                {selectors?.activity_types.map((a) => (
                  <option value={a.value}>{a.label}</option>
                ))}
              </datalist>
            </div>
          ) : (
            <SelectorPicker
              value={outcomeSelector.value}
              onChange={(s) => (outcomeSelector.value = s)}
              selectors={selectors}
              allowedKinds={ALL_SELECTOR_KINDS}
            />
          )}
        </div>

        {outcomeLooksContinuous() && (
          <p class="explore-warning">
            ⚠ This outcome looks continuous (it has a value most days). Event-onset may not be meaningful here
            — consider <strong>Continuous</strong> mode.
          </p>
        )}

        {mode.value === 'event' ? (
          <>
            <div class="explore-row">
              <label title={TOOLTIPS.lagWindows}>Lag windows</label>
              <input
                value={lagWindowsInput.value}
                onInput={(e) => (lagWindowsInput.value = (e.target as HTMLInputElement).value)}
                placeholder="24h,48h,7d"
                title={TOOLTIPS.lagWindows}
              />
            </div>
            <div class="explore-row">
              <label title={TOOLTIPS.collapseGap}>Collapse gap (days)</label>
              <input
                type="number"
                value={collapseGapDays.value}
                onInput={(e) =>
                  (collapseGapDays.value = parseInt((e.target as HTMLInputElement).value, 10) || 0)
                }
              />
            </div>
            <div class="explore-row">
              <label title={TOOLTIPS.denominator}>Denominator</label>
              <div class="explore-toggle">
                <button
                  class={denominator.value === 'known' ? 'active' : ''}
                  onClick={() => (denominator.value = 'known')}
                >
                  Known days
                </button>
                <button
                  class={denominator.value === 'all' ? 'active' : ''}
                  onClick={() => (denominator.value = 'all')}
                >
                  All days
                </button>
              </div>
              <span class="regime-hint">
                Use <strong>All days</strong> for presence-only metrics (e.g. headache) that only log on bad
                days; <strong>Known days</strong> for metrics that log explicit zeros.
              </span>
            </div>
          </>
        ) : (
          <>
            <div class="explore-row">
              <label>Outcome lag (days)</label>
              <input
                type="number"
                value={lagDaysInput.value}
                onInput={(e) =>
                  (lagDaysInput.value = parseInt((e.target as HTMLInputElement).value, 10) || 0)
                }
              />
            </div>
            {continuousHasNutrition() && (
              <div class="explore-row">
                <label title="Flag-only days (a meal logged with no macros) read as noisy zeros.">
                  Nutrition days
                </label>
                <div class="explore-toggle">
                  <button
                    class={nutritionCompleteness.value === 'all' ? 'active' : ''}
                    onClick={() => (nutritionCompleteness.value = 'all')}
                  >
                    All
                  </button>
                  <button
                    class={nutritionCompleteness.value === 'complete_only' ? 'active' : ''}
                    onClick={() => (nutritionCompleteness.value = 'complete_only')}
                  >
                    Full macros only
                  </button>
                </div>
                <span class="regime-hint">
                  Exclude days logged without real macros (flag-only). The result shows how many aligned days
                  had full nutrition either way.
                </span>
              </div>
            )}
          </>
        )}

        <div class="explore-row">
          <label title={TOOLTIPS.regime}>Regime</label>
          <div class="explore-regime">
            <input
              type="date"
              value={periodStart.value}
              onInput={(e) => (periodStart.value = (e.target as HTMLInputElement).value)}
            />
            <span>to</span>
            <input
              type="date"
              value={periodEnd.value}
              onInput={(e) => (periodEnd.value = (e.target as HTMLInputElement).value)}
            />
            {!periodStart.value && (
              <span class="regime-hint">
                or last
                <input
                  type="number"
                  class="period-days-input"
                  value={periodDays.value}
                  onInput={(e) =>
                    (periodDays.value = parseInt((e.target as HTMLInputElement).value, 10) || 90)
                  }
                />
                days
              </span>
            )}
          </div>
        </div>

        <div class="explore-row">
          <button class="explore-run" onClick={() => (runToken.value += 1)}>
            Run analysis
          </button>
        </div>
      </div>

      {resultQuery.isFetching && <div class="loading">Analyzing…</div>}
      {resultQuery.isError && (
        <div class="explore-error">
          {correlationErrorText(
            resultQuery.error,
            apiErrorMessage(resultQuery.error, 'Analysis failed. Check the inputs and retry.'),
          )}
        </div>
      )}
      {result?.kind === 'event' && (
        <EventOutcomeResults
          data={result.data}
          triggerLabel={eventTriggerLabel(result.trigger, selectors, result.minMinutes)}
        />
      )}
      {result?.kind === 'continuous' && <ContinuousResults data={result.data} selectors={selectors} />}
    </div>
  )
}
