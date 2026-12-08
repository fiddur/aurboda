import type { ScorecardArea } from '@aurboda/api-spec'

import type { TimeSeriesPoint } from '../../db/types.ts'
import type { ScorecardSubject } from '../scorecard/score.ts'
import type { ScorecardInputs } from '../scorecard/values.ts'

import { computeScorecard } from '../scorecard/score.ts'
import { scoreDays } from '../strength-score-metrics/series.ts'

const earliestInput = (inputs: ScorecardInputs): Date | undefined => {
  let earliest: number | undefined
  for (const list of [...inputs.metrics.values(), ...inputs.records.values()]) {
    const first = list[0]?.time.getTime()
    if (first !== undefined && (earliest === undefined || first < earliest)) earliest = first
  }
  return earliest === undefined ? undefined : new Date(earliest)
}

/**
 * One `fitness_score` point per local day, from the day of the earliest input through today, on every day the
 * scorecard has a score: evaluated at the end of the day (at `now` for today), stored at local noon.
 */
export const fitnessScorePoints = (
  definition: { areas: ScorecardArea[] },
  inputs: ScorecardInputs,
  subjectAt: (at: Date) => ScorecardSubject,
  now: Date,
  tz: string,
): TimeSeriesPoint[] => {
  const first = earliestInput(inputs)
  if (!first) return []
  return scoreDays(first, now, tz).flatMap(({ at, time }) => {
    const { score } = computeScorecard(definition, inputs, subjectAt(at), at)
    return score === null
      ? []
      : [{ metric: 'fitness_score', source: 'aurboda', time, unit: 'points', value: score }]
  })
}
