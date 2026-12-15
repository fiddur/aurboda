import { auth } from '../../state/auth'
import { ReactionCard } from './ReactionCard'
import { SpanCard } from './SpanCard'
import './style.scss'

export function Tests() {
  const isLoggedIn = Boolean(auth.value.token)
  return (
    <div class="page tests-page">
      <h1>Tests</h1>
      {isLoggedIn ? (
        <>
          <p class="tests-intro">Short tests you can take any time. Each run is logged as metrics.</p>
          <p class="tests-disclaimer">
            For following yourself over time: these numbers have no clinical meaning, and device, input and
            practice all move them. Measured runs become metrics you can compare in{' '}
            <a href="/correlations">Analyze</a>.
          </p>
          <ReactionCard />
          <SpanCard />
        </>
      ) : (
        <p>Please log in to take a test.</p>
      )}
    </div>
  )
}
