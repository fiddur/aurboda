import {
  type ActivityMeasure,
  recordMeasures,
  type StrengthScoreGroup,
  strengthScoreGroups,
} from '@aurboda/api-spec'

export type RecordMeasure = (typeof recordMeasures)[number]

/** A starting point of the New challenge form: how much a fitness assessment, the strength score or one exercise's record improves. */
export type ChallengePrefill =
  | { new: 'assessment' }
  | { new: 'strength'; group?: StrengthScoreGroup }
  | { new: 'exercise'; exercise?: string; measure?: RecordMeasure }

const isRecordMeasure = (measure: string | undefined): measure is RecordMeasure =>
  (recordMeasures as readonly (string | undefined)[]).includes(measure)

const isScoreGroup = (group: string | undefined): group is StrengthScoreGroup =>
  (strengthScoreGroups as readonly (string | undefined)[]).includes(group)

export const challengesHref = (prefill: ChallengePrefill): string => {
  const params = new URLSearchParams({ new: prefill.new })
  if (prefill.new === 'strength') {
    if (prefill.group) params.set('group', prefill.group)
  } else if (prefill.new === 'exercise') {
    if (prefill.exercise) params.set('exercise', prefill.exercise)
    if (prefill.measure) params.set('measure', prefill.measure)
  }
  return `/challenges?${params.toString()}`
}

/** The starting point a Challenges URL asks for; an unknown group or measure is left out. */
export const challengePrefillFromQuery = (
  query: Record<string, string | undefined>,
): ChallengePrefill | undefined => {
  if (query.new === 'strength') {
    return { new: 'strength', ...(isScoreGroup(query.group) ? { group: query.group } : {}) }
  }
  if (query.new === 'assessment') return { new: 'assessment' }
  if (query.new !== 'exercise') return undefined
  const exercise = query.exercise?.trim()
  return {
    new: 'exercise',
    ...(exercise ? { exercise } : {}),
    ...(isRecordMeasure(query.measure) ? { measure: query.measure } : {}),
  }
}

const CHALLENGE_FRIENDS = 'Challenge friends'

export const assessmentChallengeLinks: { href: string; label: string }[] = [
  { href: challengesHref({ new: 'assessment' }), label: CHALLENGE_FRIENDS },
]

export const strengthChallengeLinks = (group?: StrengthScoreGroup): { href: string; label: string }[] => [
  { href: challengesHref({ new: 'strength', ...(group ? { group } : {}) }), label: CHALLENGE_FRIENDS },
]

/** The ⋮ menu entry of a strength exercise's record. */
export const exerciseChallengeLinks = (
  exercise: string,
  measure: ActivityMeasure,
): { href: string; label: string }[] =>
  isRecordMeasure(measure)
    ? [{ href: challengesHref({ exercise, measure, new: 'exercise' }), label: CHALLENGE_FRIENDS }]
    : []
