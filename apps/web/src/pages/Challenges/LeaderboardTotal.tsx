import type { StandingLabel } from './spec-label'

/** A member's result, and under an improvement where it started and where it is. */
export const LeaderboardTotal = ({ detail, total }: StandingLabel) => (
  <>
    {total}
    {detail && <span class="challenge-total-detail">{detail}</span>}
  </>
)
