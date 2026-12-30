import {
  CHALLENGE_SCORECARD_MAX_TESTS,
  type Scorecard,
  type ScorecardArea,
  type ScorecardDefinition,
  type ScorecardTemplate,
} from '@aurboda/api-spec'

import { definitionOf } from '../Fitness/editModel'
import { hasTests } from '../Fitness/fitnessModel'

export interface AssessmentCard {
  card: ScorecardDefinition
  /** Names of the tests that only this server can read, which the challenge can not have. */
  leftOut: string[]
}

export const assessmentCard = (scorecard: Pick<Scorecard, 'areas' | 'name'>): AssessmentCard => ({
  card: definitionOf({
    areas: scorecard.areas
      .map((area) => ({ ...area, rows: area.rows.filter((row) => !row.local_only) }))
      .filter((area) => area.rows.length > 0),
    name: scorecard.name,
  }),
  leftOut: scorecard.areas.flatMap((area) => area.rows.filter((r) => r.local_only).map((r) => r.name)),
})

export interface AssessmentOption extends AssessmentCard {
  label: string
  value: string
}

/** The scorecards a challenge can start from: the user's own first, then the templates. */
export const assessmentOptions = (
  scorecard: Pick<Scorecard, 'areas' | 'name'> | null | undefined,
  templates: readonly Pick<ScorecardTemplate, 'areas' | 'id' | 'name'>[],
): AssessmentOption[] => [
  ...(scorecard && hasTests(scorecard)
    ? [{ ...assessmentCard(scorecard), label: 'My scorecard', value: 'own' }]
    : []),
  ...templates.map((template) => ({
    ...assessmentCard(template),
    label: template.name,
    value: `template:${template.id}`,
  })),
]

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`

type Areas = readonly Pick<ScorecardArea, 'rows'>[]

const testsOf = (areas: Areas) => areas.flatMap((area) => area.rows)

/** The areas with only the tests that give points. */
export const scoredAreas = <Area extends Pick<ScorecardArea, 'rows'>>(areas: readonly Area[]): Area[] =>
  areas
    .map((area) => ({ ...area, rows: area.rows.filter((row) => row.reference) }))
    .filter((area) => area.rows.length > 0)

/** `18 tests in 8 areas`, counting the tests that give points. */
export const cardSize = ({ areas }: { areas: Areas }): string => {
  const scored = scoredAreas(areas)
  return `${plural(testsOf(scored).length, 'test')} in ${plural(scored.length, 'area')}`
}

/** Why a challenge can not be scored on this card, if so. */
export const cardProblem = ({ areas }: { areas: Areas }): string | undefined => {
  const tests = testsOf(areas)
  if (!tests.some((row) => row.reference)) return 'This scorecard has no test with a level to reach.'
  return tests.length > CHALLENGE_SCORECARD_MAX_TESTS
    ? `A challenge takes at most ${CHALLENGE_SCORECARD_MAX_TESTS} tests, and this scorecard has ${tests.length}.`
    : undefined
}
