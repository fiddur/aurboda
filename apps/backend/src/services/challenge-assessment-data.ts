/** Reads what an assessment challenge is scored on, for one member, and tells when that has changed. */
import type {
  ChallengeEffectiveBucketSize,
  ChallengeOwnTestArea,
  ScorecardDefinition,
} from '@aurboda/api-spec'

import { createHash } from 'node:crypto'

import type { ImprovementWindow } from './challenge-improvement-data.ts'
import type { MilestoneRows } from './challenge-milestones.ts'

import {
  expandActivityTypes,
  getMetricChangeAggregates,
  getStrengthScoreInputAggregates,
  getTimeBucketStarts,
  getUserSettings,
} from '../db/index.ts'
import {
  type Assessment,
  type AssessmentInput,
  assessmentMilestoneRows,
  assessmentSeries,
  smoothed,
} from './challenge-assessment.ts'
import { dayEndInTz, dayKey } from './day-keys.ts'
import { loadExerciseCatalog } from './exercise-catalog.ts'
import { readStampInputs } from './fitness-score-metrics/refresh.ts'
import { dataStamp } from './fitness-score-metrics/stamp.ts'
import { metricLastChange } from './metric-last-change.ts'
import { defaultScorecardLoadDeps } from './scorecard/index.ts'
import { loadScorecardInputs, neededInputs } from './scorecard/load.ts'
import { computeRow } from './scorecard/score.ts'
import { type ScorecardInputs, windowStart } from './scorecard/values.ts'
import { bodyweightLookup } from './strength-score.ts'

/** Bump whenever the scoring changes, so that every stored standing is computed again. */
const ASSESSMENT_VERSION = 1

export interface AssessmentWindow extends ImprovementWindow {
  bucketSize: ChallengeEffectiveBucketSize
}

const earlier = (a: Date, b: Date): Date => (a < b ? a : b)

const longestWindow = ({ areas }: ScorecardDefinition): number =>
  Math.max(...areas.flatMap((area) => area.rows.map((row) => row.window_months)))

/** Results are read through today and not until now, as a stored standing is good for the whole day. */
const endOfToday = (now: Date, tz: string): Date => dayEndInTz(dayKey(now, tz), tz)

const resultTimes = ({ metrics, records }: ScorecardInputs): Date[] =>
  [...metrics.values(), ...records.values()].flatMap((list) => list.map(({ time }) => time))

type LoadedInputs = Awaited<ReturnType<typeof loadScorecardInputs>>

const assessmentInput = (
  definition: ScorecardDefinition,
  { inputs, subjectAt, subjectChanges, weights }: LoadedInputs,
  { end, start, tz }: AssessmentWindow,
): Omit<AssessmentInput, 'bucketOf'> => {
  const bodyweightAt = bodyweightLookup(smoothed(weights).map(({ at, value }) => [at, value]))
  return {
    dayOf: (time) => dayKey(time, tz),
    definition,
    end,
    inputs,
    start,
    subjectAt: (time) => {
      const bodyweight = bodyweightAt(time)
      return { ...subjectAt(time), ...(bodyweight !== undefined && { bodyweight_kg: bodyweight }) }
    },
    subjectChanges,
  }
}

const scoreAssessment = async (
  user: string,
  definition: ScorecardDefinition,
  loaded: LoadedInputs,
  window: AssessmentWindow,
  now: Date,
): Promise<Assessment> => {
  const { bucketSize, end, start, tz } = window
  const times = [
    ...new Set([...resultTimes(loaded.inputs), ...loaded.subjectChanges].map((time) => time.getTime())),
  ].filter((time) => time >= start.getTime() && time < end.getTime())
  // A daily value can be stamped later today than now: it belongs to the bucket of now.
  const starts = await getTimeBucketStarts(
    user,
    times.map((time) => earlier(new Date(time), now)),
    bucketSize,
    tz,
  )
  const buckets = new Map(times.map((time, i) => [time, starts[i].toISOString()]))
  return assessmentSeries({
    ...assessmentInput(definition, loaded, window),
    bucketOf: (time) => buckets.get(time.getTime()) ?? time.toISOString(),
  })
}

const lastResultChange = async (
  user: string,
  definition: ScorecardDefinition,
  { records }: ScorecardInputs,
  from: Date,
  until: Date,
): Promise<Date | null> => {
  const { bodyweight, height, metrics } = neededInputs(definition.areas)
  const read = new Set([...metrics, ...(bodyweight ? ['weight'] : []), ...(height ? ['height'] : [])])
  const changes = await Promise.all([...read].map((metric) => metricLastChange(user, metric, from, until)))
  const recorded = [...records.values()].map((list) => list.at(-1)?.time ?? null)
  const latest = [...changes, ...recorded].filter((time) => time !== null).map((time) => time.getTime())
  return latest.length === 0 ? null : new Date(Math.max(...latest))
}

const loadAssessment = async (
  user: string,
  definition: ScorecardDefinition,
  window: AssessmentWindow,
  now: Date,
): Promise<{ from: Date; loaded: LoadedInputs; until: Date }> => {
  const from = windowStart(window.start, longestWindow(definition))
  const until = earlier(new Date(window.end.getTime() - 1), endOfToday(now, window.tz))
  const deps = defaultScorecardLoadDeps()
  return { from, loaded: await loadScorecardInputs(user, definition.areas, until, now, deps, from), until }
}

export const resolveAssessment = async (
  user: string,
  definition: ScorecardDefinition,
  window: AssessmentWindow,
  now: Date,
): Promise<Assessment & { last_updated: string | null }> => {
  const { from, loaded, until } = await loadAssessment(user, definition, window, now)
  const [assessment, changed] = await Promise.all([
    scoreAssessment(user, definition, loaded, window, now),
    lastResultChange(user, definition, loaded.inputs, from, until),
  ])
  return { ...assessment, last_updated: (assessment.baseline !== null && changed?.toISOString()) || null }
}

export const resolveAssessmentMilestoneRows = async (
  user: string,
  definition: ScorecardDefinition,
  window: AssessmentWindow,
  now: Date,
): Promise<MilestoneRows> => {
  const { loaded } = await loadAssessment(user, definition, window, now)
  return assessmentMilestoneRows(assessmentInput(definition, loaded, window))
}

/** A string that stays the same while nothing the member's assessment follows from has changed. */
export const assessmentStamp = async (
  user: string,
  definition: ScorecardDefinition,
  { bucketSize, end, start, tz }: AssessmentWindow,
  now: Date,
): Promise<string> => {
  const [inputs, settings] = await Promise.all([
    readStampInputs(user, definition.areas, {
      catalogVersion: () => loadExerciseCatalog().version,
      expandActivityTypes,
      getMetricChangeAggregates,
      getStrengthScoreInputAggregates,
    }),
    getUserSettings(user),
  ])
  const stamp = JSON.stringify([
    ASSESSMENT_VERSION,
    definition,
    start.toISOString(),
    end.toISOString(),
    bucketSize,
    tz,
    settings?.sex ?? null,
    dayKey(earlier(now, end), tz),
    ...dataStamp(inputs),
  ])
  return createHash('sha256').update(stamp).digest('hex')
}

/** The member's own results on the challenge's tests, with the points the challenge counts. */
export const resolveOwnTests = async (
  user: string,
  definition: ScorecardDefinition,
  window: AssessmentWindow,
  now: Date,
): Promise<ChallengeOwnTestArea[]> => {
  const loaded = await loadScorecardInputs(
    user,
    definition.areas,
    endOfToday(now, window.tz),
    now,
    defaultScorecardLoadDeps(),
  )
  const { breakdown } = await scoreAssessment(user, definition, loaded, window, now)
  const points = new Map(breakdown.map((test) => [test.id, test]))
  const subject = loaded.subjectAt(now)
  return definition.areas.map((area) => ({
    id: area.id,
    name: area.name,
    rows: area.rows.map((row) => {
      const { baseline = null, current = null } = points.get(row.id) ?? {}
      return {
        ...computeRow(row, loaded.inputs, subject, now, loaded.unitOf),
        ...(baseline !== null && { start_points: baseline }),
        ...(current !== null && { current_points: current }),
      }
    }),
  }))
}
