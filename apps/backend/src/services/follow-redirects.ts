import type { GuardedFetch } from './guarded-fetch.ts'

const DEFAULT_MAX_REDIRECTS = 3
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/** The address a redirect leads to, `null` when it names none, `undefined` when it is no redirect. */
const redirectTarget = (response: Response, url: string): string | null | undefined => {
  if (!REDIRECT_STATUSES.has(response.status)) return undefined
  const location = response.headers.get('location')
  return location && URL.canParse(location, url) ? new URL(location, url).href : null
}

/**
 * Fetches `url`, following redirects. `fetch` follows none itself and refuses addresses that are not
 * public, so every hop here goes through that check. Answers with the address the response came
 * from, or null for a redirect without a usable `Location` or past `maxRedirects`.
 */
export const fetchFollowingRedirects = async (
  url: string,
  {
    fetch,
    headers,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
  }: { fetch: GuardedFetch; headers?: Record<string, string>; maxRedirects?: number },
): Promise<{ response: Response; url: string } | null> => {
  let current = url
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const response = await fetch(current, { headers })
    const target = redirectTarget(response, current)
    if (target === undefined) return { response, url: current }
    if (target === null) return null
    current = target
  }
  return null
}
