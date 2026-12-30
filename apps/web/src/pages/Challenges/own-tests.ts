import type { ChallengeOwnTestArea, ChallengeOwnTestRow } from '@aurboda/api-spec'

/** The tests that give points and that the user has no result for, from before the challenge or in it. */
export const testsWithoutResult = (areas: readonly ChallengeOwnTestArea[]): ChallengeOwnTestRow[] =>
  areas.flatMap((area) =>
    area.rows.filter((row) => row.reference && row.value === undefined && row.current_points === undefined),
  )

export const withoutResultLabel = (count: number): string =>
  `${count} ${count === 1 ? 'test' : 'tests'} without a result yet`

/** The address a member is known by, as their server gives it to a challenge's host. */
export const ownProfileUrl = (origin: string, user: string | undefined): string | undefined =>
  user ? `${origin}/u/${encodeURIComponent(user)}` : undefined
