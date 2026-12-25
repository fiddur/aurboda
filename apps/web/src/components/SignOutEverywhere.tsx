import { useState } from 'preact/hooks'

import { apiErrorMessage } from '../state/api'

interface SignOutEverywhereProps {
  question: string
  done: string
  /** Rejects with the server's error, which is shown under the button. */
  onSignOut: () => Promise<void>
}

/** The button that ends an account's sessions, after a confirm: one's own, or a user's for an admin. */
export function SignOutEverywhere({ question, done, onSignOut }: SignOutEverywhereProps) {
  const [state, setState] = useState<
    { status: 'idle' | 'busy' | 'done' } | { status: 'error'; error: string }
  >({ status: 'idle' })

  const onClick = async () => {
    if (!window.confirm(question)) return
    setState({ status: 'busy' })
    try {
      await onSignOut()
      setState({ status: 'done' })
    } catch (err) {
      setState({ error: apiErrorMessage(err, 'Signing out failed'), status: 'error' })
    }
  }

  return (
    <>
      <button type="button" disabled={state.status === 'busy'} onClick={() => void onClick()}>
        {state.status === 'busy' ? 'Signing out…' : 'Sign out everywhere'}
      </button>
      {state.status === 'error' && (
        <p class="error" role="alert">
          {state.error}
        </p>
      )}
      {state.status === 'done' && (
        <p class="success" role="status">
          {done}
        </p>
      )}
    </>
  )
}
