import type { ProviderSyncStatus } from '@aurboda/api-spec'

/** When a pass stopped on Wahoo's rate limit and the hold has not passed: the time the next one may go on. */
export const wahooHoldUntil = (states: ProviderSyncStatus[] | undefined, now: Date): Date | null => {
  const holds = (states ?? [])
    .map((state) => (state.retry_after ? new Date(state.retry_after) : null))
    .filter((until): until is Date => until !== null && until.getTime() > now.getTime())
  return holds.length === 0 ? null : new Date(Math.max(...holds.map((until) => until.getTime())))
}

/** The line about the history still being listed, or null once the whole history has been listed. */
export const wahooHistoryText = (
  complete: boolean | undefined,
  nextPage: number | undefined,
): string | null => {
  if (complete !== false) return null
  const pages = Math.max(0, (nextPage ?? 1) - 1)
  return pages === 0
    ? 'History: not listed yet; the next syncs go through it.'
    : `History: ${pages} ${pages === 1 ? 'page' : 'pages'} imported, continuing.`
}
