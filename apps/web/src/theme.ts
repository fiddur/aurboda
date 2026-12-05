import type { GoalDayStatus, SleepDebtSeverity } from '@aurboda/api-spec'

/**
 * The colours code holds as values: series and category colours, and the few that go where a CSS
 * variable cannot (a data URI, a colour input, colour arithmetic). Chrome drawn from code (axes, grid
 * lines, label text, borders) uses `var(--…)` from styles/_tokens.scss instead. See docs/web-theme.md.
 */

/** The logo teal, for a single-series or default line, bar or area. */
export const CHART_PRIMARY = '#2b9ea7'

/** Multi-series charts (breakdowns, overlays, grouped dots): series n takes colour n, round the list. */
export const SERIES_COLORS = [
  '#8b5cf6',
  '#f97316',
  '#22c55e',
  '#3b82f6',
  '#ef4444',
  '#f59e0b',
  '#ec4899',
  '#14b8a6',
]

/** A category without a colour of its own: other, unknown, unplaced. */
export const OTHER_COLOR = '#9ca3af'

/** Lines of the combined metric chart, by metric; a metric not listed takes the next fallback. */
export const METRIC_LINE_COLORS: Record<string, string> = {
  body_battery: '#a855f7',
  heart_rate: '#ef4444',
  hrv_rmssd: '#14b8a6',
  respiratory_rate: '#6366f1',
  spo2: '#0ea5e9',
  stress_level: '#f97316',
}
export const METRIC_LINE_FALLBACK_COLORS = [
  '#8b5cf6',
  '#ec4899',
  '#06b6d4',
  '#84cc16',
  '#f43f5e',
  '#0891b2',
  '#d946ef',
  '#eab308',
]

/** Single trend lines that are not `CHART_PRIMARY`. */
export const TREND_COLORS = {
  durationActivity: '#f97316',
  heartRate: '#ef4444',
  metric: '#2563eb',
}

/** The sparkline card's colour until one is picked. */
export const SPARKLINE_DEFAULT_COLOR = '#3b82f6'

/** What a colour input shows while no colour is set. */
export const UNSET_COLOR_INPUT = '#888888'

/** Garmin's stress bands: rest 0–25, low 26–50, medium 51–75, high 76–100. */
export const STRESS_BAND_COLORS = {
  high: '#c2410c',
  low: '#fdba74',
  medium: '#f97316',
  rest: '#3b82f6',
} as const

/** The impact charts' three metrics, and the extras in the order they are ticked. */
export const IMPACT_METRIC_COLORS = {
  hr: '#ef4444',
  hrv: '#10b981',
  stress: '#f59e0b',
}
export const IMPACT_EXTRA_COLORS = ['#8b5cf6', '#0ea5e9', '#ec4899', '#64748b'] as const

/** HRV before, during and after an event. */
export const IMPACT_PHASE_COLORS = {
  after: '#10b981',
  before: '#9ca3af',
  during: CHART_PRIMARY,
}

/** Health Connect sleep stages: 1 awake, 2 sleeping (stage unknown), 3 out of bed, 4 light, 5 deep, 6 REM. */
export const SLEEP_STAGE_COLORS: Record<number, string> = {
  1: '#f59e0b',
  2: '#94a3b8',
  3: '#9ca3af',
  4: '#93c5fd',
  5: '#4338ca',
  6: '#7c3aed',
}

export const SLEEP_SCORE_COLOR = '#3b82f6'

/** A night's length: 7–9 hours, 6–7 or over 9, under 6. */
export const SLEEP_DURATION_COLORS = {
  near: '#f59e0b',
  optimal: '#22c55e',
  short: '#ef4444',
}

export const SLEEP_DEBT_COLORS: Record<SleepDebtSeverity, string> = {
  mild: '#eab308',
  moderate: '#f97316',
  none: '#22c55e',
  severe: '#ef4444',
}

/** Heart-rate zones 0 (below threshold) to 5 (max effort), as the Android app draws them. */
export const HR_ZONE_COLORS = ['#9E9E9E', '#64B5F6', '#4CAF50', '#FFC107', '#FF9800', '#F44336']

/** An exercise on the timeline, by the heart-rate zone it spent longest in. */
export const EXERCISE_ZONE_COLORS: Record<number, string> = {
  0: '#22c55e',
  1: '#22c55e',
  2: '#3b82f6',
  3: '#f59e0b',
  4: '#f97316',
  5: '#ef4444',
}

/** The built-in rest and sleep activity types. */
export const BUILTIN_ACTIVITY_COLORS: Record<string, string> = {
  meditation: '#a855f7',
  nap: '#60a5fa',
  rest: '#86efac',
  sleep: '#3b82f6',
}

/** An activity whose type has no colour. */
export const ACTIVITY_FALLBACK_COLOR = '#6b7280'

/** Duration activities on the timeline and the activity cards; a type not listed takes the default. */
export const DURATION_ACTIVITY_COLORS: Record<string, string> = {
  breathwork: '#a855f7',
  holosync: '#8b5cf6',
  hot_bath: '#f97316',
  sauna: '#ef4444',
  sex: '#ec4899',
  vocal_training: '#06b6d4',
  yin_yoga: '#a855f7',
}
export const DURATION_ACTIVITY_DEFAULT_COLOR = '#f59e0b'

/** Where a place visit comes from. */
export const PLACE_SOURCE_COLORS: Record<string, string> = {
  detected: '#f97316',
  home_assistant: '#a855f7',
  named: '#22c55e',
  owntracks: '#3b82f6',
  unknown: OTHER_COLOR,
}

/** The timeline's places, in order of first appearance. */
export const PLACE_COLORS = [
  '#f59e0b',
  '#10b981',
  '#8b5cf6',
  '#ec4899',
  '#06b6d4',
  '#f97316',
  '#84cc16',
  '#6366f1',
]

export const TIMELINE_COLORS = {
  comment: '#64748b',
  meal: '#f59e0b',
  music: '#ec4899',
  now: '#ef4444',
  tag: '#8b5cf6',
}

/** Tags on the timeline, by source. */
export const TAG_SOURCE_COLORS: Record<string, string> = {
  calendar: '#f59e0b',
  default: TIMELINE_COLORS.tag,
  lastfm: '#ec4899',
  manual: TIMELINE_COLORS.tag,
  oura: TIMELINE_COLORS.tag,
}

/** Screen-time productivity, -2 (very distracting) to 2 (very productive). */
export const PRODUCTIVITY_COLORS: Record<number, string> = {
  '-1': '#f97316',
  '-2': '#ef4444',
  0: '#9ca3af',
  1: '#3b82f6',
  2: '#22c55e',
}

/** Screen time on the timeline: a top-level category without a colour, and time in no category. */
export const SCREENTIME_COLORS = {
  default: '#6366f1',
  uncategorized: '#6b7280',
}

/** The timeline's metric tracks and daily metric rows. */
export const TIMELINE_METRIC_COLORS = {
  calories: '#f59e0b',
  hr: '#ef4444',
  hrv: '#10b981',
  steps: '#9ca3af',
  stress: '#f97316',
  weight: '#0ea5e9',
}

/** Training load: fitness (CTL), fatigue (ATL), form (TSB), the day's impulses, ATL bars and recovery zones. */
export const TRAINING_LOAD_COLORS = {
  activityImpulse: '#60a5fa',
  atl: '#f97316',
  atlBarHigh: '#dc2626',
  atlBarLow: '#93c5fd',
  atlBarMid: '#f97316',
  ctl: '#3b82f6',
  trainingImpulse: '#8b5cf6',
  tsbFatigued: '#ef4444',
  tsbFresh: '#22c55e',
  zoneBalanced: 'rgba(34, 197, 94, 0.06)',
  zoneStrained: 'rgba(249, 115, 22, 0.06)',
  zoneUndertrained: 'rgba(59, 130, 246, 0.06)',
  zoneVeryStrained: 'rgba(239, 68, 68, 0.06)',
}

/** The day overview card's metric line. */
export const DAY_OVERVIEW_LINE_COLOR = '#0ea5e9'

/** The Data page's item types; activities take `DATA_ACTIVITY_COLORS`. */
export const DATA_ITEM_COLORS = {
  location: '#6366f1',
  meal: '#ef4444',
  media: '#ec4899',
  metric: '#f59e0b',
  report: '#14b8a6',
  screentime: '#8b5cf6',
}
export const DATA_ACTIVITY_COLORS: Record<string, string> = {
  exercise: '#10b981',
  ...BUILTIN_ACTIVITY_COLORS,
}

/** A lab value's marker on its reference range, by flag. */
export const REFERENCE_FLAG_COLORS: Record<string, string> = {
  critical_high: '#dc2626',
  critical_low: '#dc2626',
  high: '#f59e0b',
  low: '#f59e0b',
  normal: '#22c55e',
}
export const REFERENCE_UNFLAGGED_COLOR = '#6b7280'

/** A goal's day against its target, and the target band. */
export const GOAL_STATUS_COLORS: Record<GoalDayStatus, string> = {
  below: '#757575',
  met: '#4caf50',
  over: '#f44336',
}
export const GOAL_TARGET_BAND_COLOR = 'rgba(76,175,80,0.15)'

/** Correlation charts: the absent group, the regression line, a significant lag. */
export const CORRELATION_COLORS = {
  absent: '#9aa0a6',
  regression: '#e0457b',
  significant: '#2e7d32',
}

/**
 * Challenge member lines, in leaderboard order. Mirrored by `CHALLENGE_MEMBER_COLORS` in
 * `apps/android/.../widget/ChallengeWidgetModel.kt` so a member has the same colour on
 * the phone as on the web page — change both together.
 */
export const CHALLENGE_MEMBER_COLORS = [
  '#2b9ea7',
  '#f59e0b',
  '#a855f7',
  '#e11d48',
  '#84cc16',
  '#f472b6',
  '#3b82f6',
  '#a16207',
] as const

/** The silhouette avatar of an actor without an icon, drawn in a data URI. */
export const FALLBACK_AVATAR_COLORS = {
  background: '#cbd5e1',
  figure: '#fff',
}
