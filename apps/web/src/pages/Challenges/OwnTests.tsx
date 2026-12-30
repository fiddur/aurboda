import type { ChallengeSpec } from '@aurboda/api-spec'

import { useQuery } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { fetchOwnChallengeTests } from '../../state/api'
import { onlyFrom } from '../Fitness/editModel'
import { missingNotices, rowActions } from '../Fitness/fitnessModel'
import '../Fitness/style.scss'
import { testsWithoutResult, withoutResultLabel } from './own-tests'

const FIRST_SHOWN = 5

function TestsToAdd({ challengeUrl }: { challengeUrl: string }) {
  const [showAll, setShowAll] = useState(false)
  const { data: areas } = useQuery({
    queryFn: () => fetchOwnChallengeTests(challengeUrl),
    queryKey: ['challengeOwnTests', challengeUrl],
    // A result logged through one of the links is there on the way back.
    staleTime: 0,
  })
  if (!areas) return null
  const tests = testsWithoutResult(areas)
  const notices = missingNotices({ areas })
  if (tests.length === 0 && notices.length === 0) return null

  return (
    <section class="challenge-own-tests">
      <h2>Your tests</h2>
      {notices.length > 0 && (
        <div class="fitness-notice">
          {notices.map((n) => (
            <p key={n.href}>
              <a href={n.href}>{n.link}</a>
              {n.rest}
            </p>
          ))}
        </div>
      )}
      {tests.length > 0 && <p class="fitness-muted">{withoutResultLabel(tests.length)}</p>}
      <ul class="fitness-rows">
        {(showAll ? tests : tests.slice(0, FIRST_SHOWN)).map((row) => (
          <li key={row.id} class="fitness-row">
            <div class="fitness-row-head">
              <span class="fitness-row-name">
                {row.name}
                {onlyFrom(row) && <span class="fitness-muted"> {onlyFrom(row)}</span>}
              </span>
              <span class="fitness-row-end">
                {rowActions(row).map((a) => (
                  <a key={a.label} href={a.href} class="fitness-pill fitness-pill--action">
                    {a.label}
                  </a>
                ))}
              </span>
            </div>
          </li>
        ))}
      </ul>
      {!showAll && tests.length > FIRST_SHOWN && (
        <button type="button" class="btn-secondary" onClick={() => setShowAll(true)}>
          Show all {tests.length}
        </button>
      )}
    </section>
  )
}

/** What a member of an ongoing assessment challenge can still add: the tests without a result, and what the levels need. */
export const OwnTests = ({
  challengeUrl,
  endTs,
  spec,
}: {
  challengeUrl: string
  endTs: string
  spec: ChallengeSpec
}) =>
  spec.scorecard && Date.now() < new Date(endTs).getTime() ? <TestsToAdd challengeUrl={challengeUrl} /> : null
