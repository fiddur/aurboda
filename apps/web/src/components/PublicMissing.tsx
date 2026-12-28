import type { ComponentChildren } from 'preact'

import { isNotFound } from '../utils/is-not-found'

/**
 * What a public page shows when it has nothing to show. It says "not found" only once the server answered: a query
 * that stopped loading without an answer is `isPending` with no error, which is how react-query waits while offline.
 */
export function PublicMissing({
  children,
  query,
  reason,
  what,
}: {
  children?: ComponentChildren
  query?: { error: unknown; isPending: boolean }
  reason: string
  what: string
}) {
  const failed = Boolean(query?.isPending || (query?.error && !isNotFound(query.error)))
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
