import type { ComponentChildren } from 'preact'

import { isNotFound } from '../utils/is-not-found'

/** What a public page shows when it has nothing to show: a 404 is said as one, any other failure is not. */
export function PublicMissing({
  children,
  error,
  reason,
  what,
}: {
  children?: ComponentChildren
  error: unknown
  reason: string
  what: string
}) {
  const failed = Boolean(error) && !isNotFound(error)
  return (
    <>
      <h1>{failed ? `${what} could not be loaded` : `${what} not found`}</h1>
      {failed ? (
        <p class="public-muted" role="alert">
          Something went wrong on the way. Try again in a moment.
        </p>
      ) : (
        <p class="public-muted">{reason}</p>
      )}
      {children}
    </>
  )
}
