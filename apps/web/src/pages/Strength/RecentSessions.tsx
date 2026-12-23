import type { StrengthPlan } from '@aurboda/api-spec'

import { detailUrl } from './constants'
import { savedAsPlan } from './planModel'
import { exerciseListLabel, type RepeatCandidate, sessionDateLabel } from './startModel'

const repeatUrl = (id: string) => `/strength/live?repeat=${encodeURIComponent(id)}`

export const RecentSessions = ({
  candidates,
  isError,
  isLoading,
  plans,
  onStart,
}: {
  candidates: RepeatCandidate[]
  isError: boolean
  isLoading: boolean
  plans: StrengthPlan[]
  onStart: (event: MouseEvent, url: string) => void
}) => (
  <section class="strength-section">
    <h2>Recent sessions</h2>
    {isLoading && <p class="loading">Loading…</p>}
    {isError && <p class="strength-error">Your recent sessions could not be loaded.</p>}
    {!isLoading && !isError && candidates.length === 0 && (
      <p class="strength-muted">No sessions with sets in the last 90 days.</p>
    )}
    <ul class="strength-repeat-list">
      {candidates.map((c) => {
        const saved = savedAsPlan(c.plan_id, plans)
        return (
          <li key={c.id} class="strength-card strength-repeat">
            <div class="strength-repeat-text">
              <a href={detailUrl(c.id)}>{sessionDateLabel(c.start_time, c.minutes)}</a>
              <span class="strength-muted">{exerciseListLabel(c.names)}</span>
            </div>
            <div class="strength-row-actions strength-repeat-actions">
              {saved ? (
                <span class="strength-muted">Saved as {saved.name}</span>
              ) : (
                <a class="btn-secondary" href={`/strength/plan/new?from=${encodeURIComponent(c.id)}`}>
                  Save as a workout
                </a>
              )}
              <a class="btn-secondary" href={repeatUrl(c.id)} onClick={(e) => onStart(e, repeatUrl(c.id))}>
                Repeat
              </a>
            </div>
          </li>
        )
      })}
    </ul>
  </section>
)
