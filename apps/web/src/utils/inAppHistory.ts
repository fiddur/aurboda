import { useLocation } from 'preact-iso'
import { useEffect } from 'preact/hooks'

interface NavigationHistory {
  currentEntry: { index: number } | null
  entries: () => { url: string | null }[]
}

type HistoryWindow = Pick<Window, 'location'> & { navigation?: NavigationHistory }

/** Going back to these would leave the app or show a sign-in step again. */
const NOT_APP_PATHS = [
  '/login',
  '/signup',
  '/oauth',
  '/confirm',
  '/recover',
  '/recover-request',
  '/verify-email',
  '/api',
]

const withoutHash = (url: string): string => url.split('#')[0]

const isAppPage = (url: string): boolean => {
  const path = url.split(/[?#]/)[0]
  return !NOT_APP_PATHS.some((other) => path === other || path.startsWith(`${other}/`))
}

export const visitsAfterRoute = (visits: readonly string[], url: string, pushed: boolean): string[] => {
  const current = withoutHash(url)
  if (visits.at(-1) === current) return [...visits]
  return pushed ? [...visits, current] : [...visits.slice(0, -1), current]
}

/** A step to any other entry than the one before (forward, or several back) makes the rest unknown. */
export const visitsAfterPop = (visits: readonly string[], url: string): string[] => {
  const current = withoutHash(url)
  return visits.at(-2) === current ? visits.slice(0, -1) : [current]
}

let visits: string[] = []

export const resetInAppHistory = (): void => {
  visits = []
}

const previousUrl = (win: HistoryWindow): string | undefined => {
  const { location, navigation } = win
  if (!navigation) return visits.at(-2)
  const index = navigation.currentEntry?.index ?? 0
  const url = navigation.entries()[index - 1]?.url
  return url?.startsWith(`${location.origin}/`) ? url.slice(location.origin.length) : undefined
}

/** Whether `history.back()` shows a page of the app. When in doubt it is false: the caller then goes to the parent page. */
export const canGoBackInApp = (win: HistoryWindow = window): boolean => {
  const previous = previousUrl(win)
  return previous !== undefined && isAppPage(previous)
}

/**
 * Follows the router for `canGoBackInApp` in browsers without the Navigation API. The visits are kept
 * here and not in `history.state`, which several pages overwrite.
 */
export const useInAppHistory = (): void => {
  // The router provides `wasPush`, but its types leave it out.
  const { url, wasPush = false } = useLocation() as ReturnType<typeof useLocation> & { wasPush?: boolean }

  useEffect(() => {
    visits = visitsAfterRoute(visits, url, wasPush)
  }, [url])

  useEffect(() => {
    const onPop = () => {
      visits = visitsAfterPop(visits, window.location.pathname + window.location.search)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
}
