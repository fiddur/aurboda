/**
 * Labels for the impact chart (an activity's effect on HRV, heart rate and stress
 * around its sessions). Shared by the web Analyze page and article block and the
 * backend's server-side impact image, so the two read the same.
 */
import type { ActivityImpactType, ControlDifference, ImpactBucket, WindowEffect } from './correlations.ts'

export const IMPACT_WINDOW_OPTIONS = [30, 60, 120, 240, 480, 720, 1440] as const
export const DEFAULT_IMPACT_WINDOW_MINUTES = 30

export const formatImpactWindow = (minutes: number): string =>
  minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`

const formatOffset = (minutes: number): string =>
  `${minutes > 0 ? '+' : minutes < 0 ? '-' : ''}${formatImpactWindow(Math.abs(minutes))}`

/** A before bucket is labelled by its start, an after bucket by its end. */
export const impactBucketLabel = (
  bucket: Pick<ImpactBucket, 'end_offset_minutes' | 'phase' | 'start_offset_minutes'>,
): string => {
  if (bucket.phase === 'during') return 'During'
  return formatOffset(bucket.phase === 'before' ? bucket.start_offset_minutes : bucket.end_offset_minutes)
}

const formatSignedChange = (value: number): string =>
  `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(1)}`

const formatChange = (value: number | null): string => (value === null ? '--' : formatSignedChange(value))

const formatMean = (value: number | null): string => (value === null ? '--' : value.toFixed(1))

/** `HRV 45.0 → 50.0 (+5.0) · 41 of 48 occurrences`, or null without paired occurrences. */
export const impactEffectSummary = (
  label: string,
  effect: WindowEffect,
  occurrences: number,
): string | null => {
  if (effect.paired_occurrences === 0 || effect.change === null) return null
  return `${label} ${formatMean(effect.before_mean)} → ${formatMean(effect.after_mean)} (${formatSignedChange(
    effect.change,
  )}) · ${effect.paired_occurrences} of ${occurrences} occurrences`
}

/**
 * `Stress falls 4.0 more than on days without it (−14.0 vs −10.0) · 12 sessions with a control`,
 * or null without paired sessions.
 */
export const impactControlSummary = (label: string, difference: ControlDifference): string | null => {
  if (difference.paired_occurrences === 0 || difference.difference === null) return null
  const n = difference.paired_occurrences
  const changes = `(${formatChange(difference.session_change)} vs ${formatChange(difference.control_change)})`
  const amount = Math.abs(difference.difference).toFixed(1)
  const verb =
    amount === '0.0' ? 'changes as' : `${difference.difference < 0 ? 'falls' : 'rises'} ${amount} more than`
  return `${label} ${verb} on days without it ${changes} · ${n} session${n === 1 ? '' : 's'} with a control`
}

export const articleImpactLabel = (block: { activity: string }): string => `Impact of ${block.activity}`

/** What to call an impact activity: a meal sensitivity's activity reads `meals with <flag name>`. */
export const impactActivityLabel = (activityType: ActivityImpactType, name: string): string =>
  activityType === 'meal_sensitivity' ? `meals with ${name}` : name

/**
 * The label for an impact that was asked for by `requested` and came back named `resolved`.
 * A deleted flag's impact comes back named by its id, which must never be shown.
 */
export const resolvedImpactActivityLabel = (
  activityType: ActivityImpactType,
  requested: string,
  resolved: string,
): string =>
  impactActivityLabel(
    activityType,
    activityType === 'meal_sensitivity' && resolved === requested ? 'a sensitivity flag' : resolved,
  )
