import type { ComponentChildren } from 'preact'

import { useErrorBoundary, useLayoutEffect, useRef } from 'preact/hooks'

import { keptQueries } from '../state/kept'
import './ErrorBoundary.css'

/**
 * Shows `children`, and in place of them that something went wrong once one of them fails to render. Without it the
 * whole app would go. A kept copy may be from an older version of the app, and would fail again at every start without
 * a connection: where one was shown, those shown are deleted and `children` mounted anew, once for each `path`.
 */
export const ErrorBoundary = ({ children, path }: { children: ComponentChildren; path?: string }) => {
  const attempt = useRef({ failed: false, path, retried: false, retrying: false })
  if (attempt.current.path !== path) {
    attempt.current = { failed: false, path, retried: false, retrying: false }
  }
  const [error, reset] = useErrorBoundary((caught) => {
    console.error(caught)
    const now = attempt.current
    now.failed = true
    // Every child that fails in the same render comes here.
    if (!now.retried) now.retrying = keptQueries.forgetShown()
    now.retried = true
  })
  const { failed, retrying } = attempt.current
  const mountsAnew = error !== undefined && (retrying || !failed)

  useLayoutEffect(() => {
    if (!mountsAnew) return
    attempt.current.failed = false
    attempt.current.retrying = false
    reset()
  })

  if (error === undefined) return <>{children}</>
  if (mountsAnew) return null
  return (
    <div class="page">
      <p role="alert">
        Something went wrong with this page.{' '}
        <button type="button" class="error-boundary-reload" onClick={() => window.location.reload()}>
          Reload
        </button>
      </p>
    </div>
  )
}
