import { focusManager, QueryClient } from '@tanstack/react-query'

import { keptQueries } from './kept'
import { retryUpTo } from './server-reach'

// TanStack Query's default focusManager only listens to `visibilitychange`,
// which fires when switching browser tabs but NOT when alt-tabbing between
// applications (e.g. terminal ↔ browser on Linux). Add a `focus` listener
// so stale queries also refetch when the browser window regains OS-level focus.
focusManager.setEventListener((handleFocus) => {
  const onVisibilityChange = () => handleFocus()
  const onFocus = () => handleFocus()

  window.addEventListener('visibilitychange', onVisibilityChange, false)
  window.addEventListener('focus', onFocus, false)

  return () => {
    window.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('focus', onFocus)
  }
})

export const queryClient = new QueryClient({
  defaultOptions: {
    // Without a connection a change fails at once, where TanStack Query would hold it back and lose it with the page.
    mutations: { networkMode: 'always' },
    queries: {
      gcTime: 30 * 60 * 1000,
      networkMode: 'always',
      persister: keptQueries.persister,
      // Off by default with this network mode.
      refetchOnReconnect: true,
      refetchOnWindowFocus: true,
      retry: retryUpTo(2),
      staleTime: 5 * 60 * 1000,
    },
  },
})
