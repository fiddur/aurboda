import { useLocation } from 'preact-iso'
import { useEffect, useState } from 'preact/hooks'

import { exchangeOidcCode, startOidcConfirm } from '../../state/api'
import { fetchConfirmation } from '../../state/api/confirmation'
import { auth, storedAuth } from '../../state/auth'
import { answeredPrompt, confirmTab } from '../../utils/confirmNotes'
import { loginNext, takeLoginNext, takeOidcVerifier } from '../../utils/oidc'
import {
  confirmStep,
  type ConfirmOutcome,
  DONE,
  finishConfirming,
  NEW_TAB_TEXTS,
  SAME_TAB_TEXTS,
  startConfirming,
} from './confirm-oidc'
import '../Login/style.css'

const CHECKING = 'Checking…'

const textsFor = (here: boolean) => (here ? SAME_TAB_TEXTS : NEW_TAB_TEXTS)

/** The page of the prompt, for the tab that left it. */
const takeWayBack = (): string => {
  confirmTab.here.set(null)
  return takeLoginNext() ?? '/'
}

const leaveForProvider = (url: string, here: boolean) => {
  // The provider's page is not to reach into the tab with the prompt.
  if (!here) window.opener = null
  // Not `assign`: the browser's Back would come to this page, which would go on to the provider again.
  window.location.replace(url)
}

/**
 * `/confirm/oidc`: confirms who the signed-in user is with a linked provider. The "Confirm it's you" prompt
 * opens it with `?provider=`, and the provider's sign-in comes back to it with `#code=` or `?oidc_error=`.
 * The prompt that opened it goes on by itself once the new session is stored.
 */
export function ConfirmOidc() {
  const { route } = useLocation()
  const [progress, setProgress] = useState(CHECKING)
  const [refusal, setRefusal] = useState<{ text: string; back: string | null } | null>(null)

  useEffect(() => {
    const cameFromHere = confirmTab.here.get() !== null
    const step = confirmStep(window.location, textsFor(cameFromHere))
    const here = step.kind === 'start' ? step.here : cameFromHere
    const texts = textsFor(here)
    if (step.kind === 'start') {
      confirmTab.here.set(here ? '1' : null)
      confirmTab.prompt.set(step.prompt)
    }
    // A code is good once, so a reload is not to try it again.
    if (window.location.hash) history.replaceState(null, '', window.location.pathname)

    const refuse = (text: string) => setRefusal({ back: here ? (loginNext() ?? '/') : null, text })

    const start = async (provider: string) => {
      const outcome = await startConfirming(provider, {
        fetchConfirmation,
        onProvider: (name) => setProgress(`Taking you to ${name}…`),
        start: startOidcConfirm,
        stored: storedAuth,
        texts,
      })
      if (outcome.ok) leaveForProvider(outcome.url, here)
      else refuse(outcome.text)
    }

    const finish = async (code: string) => {
      const outcome: ConfirmOutcome<object> = await finishConfirming(code, takeOidcVerifier(), {
        exchange: exchangeOidcCode,
        store: (session) => {
          const prompt = confirmTab.prompt.get()
          // First, for the prompt looks at it when it finds the session.
          if (prompt) answeredPrompt.set(prompt)
          auth.value = session
        },
        stored: storedAuth,
        texts,
      })
      if (!outcome.ok) {
        refuse(outcome.text)
      } else if (here) {
        route(takeWayBack(), true)
      } else {
        setProgress(DONE)
        window.close()
      }
    }

    if (step.kind === 'start') void start(step.provider)
    else if (step.kind === 'finish') void finish(step.code)
    else refuse(step.text)
  }, [])

  return (
    <div class="login-page">
      <h1>Confirming it's you</h1>
      {refusal ? (
        <p class="oidc-error" role="alert">
          {refusal.text}
        </p>
      ) : (
        <p class="signup-link" role="status">
          {progress}
        </p>
      )}
      {refusal?.back && (
        <p class="signup-link">
          <a href={refusal.back} onClick={takeWayBack}>
            Back to where you were
          </a>
        </p>
      )}
    </div>
  )
}
