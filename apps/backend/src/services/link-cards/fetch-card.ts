import type { LinkCardResult } from '../central-link-cards.ts'

import { type GuardedFetch, isUnreadableAnswer } from '../guarded-fetch.ts'
import { SafeFetchError } from '../safe-fetch.ts'
import { parseHead } from './parse-head.ts'

const MAX_REDIRECTS = 3
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml'])

const REQUEST_HEADERS = {
  Accept: 'text/html,application/xhtml+xml',
  'User-Agent': 'Aurboda/1.0 (+https://aurboda.net; link preview)',
}

const NONE: LinkCardResult = { status: 'none' }
const FAILED: LinkCardResult = { status: 'failed' }

const isReadableHtml = (headers: Headers): boolean => {
  const type = headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
  const encoding = headers.get('content-encoding')?.trim().toLowerCase() || 'identity'
  return HTML_TYPES.has(type) && encoding === 'identity'
}

const cardFrom = async (response: Response, url: string): Promise<LinkCardResult> => {
  if (response.status >= 500 || response.status === 429) return FAILED
  if (response.status !== 200 || !isReadableHtml(response.headers)) return NONE
  const bytes = new Uint8Array(await response.arrayBuffer())
  const fields = parseHead(bytes, response.headers.get('content-type'), url)
  return fields ? { ...fields, status: 'card' } : NONE
}

/** The address a redirect leads to, `null` when it names none, `undefined` when it is no redirect. */
const redirectTarget = (response: Response, url: string): string | null | undefined => {
  if (!REDIRECT_STATUSES.has(response.status)) return undefined
  const location = response.headers.get('location')
  return location && URL.canParse(location, url) ? new URL(location, url).href : null
}

/**
 * Reads the page at `url` for its preview. `fetch` follows no redirect and refuses addresses that
 * are not public, so every hop here goes through that check.
 */
export const fetchLinkCard = async (
  url: string,
  { fetch }: { fetch: GuardedFetch },
): Promise<LinkCardResult> => {
  let current = url
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await fetch(current, { headers: REQUEST_HEADERS })
      const target = redirectTarget(response, current)
      if (target === undefined) return await cardFrom(response, current)
      if (target === null) return NONE
      current = target
    }
    return NONE
  } catch (error) {
    const refused = error instanceof SafeFetchError && error.code !== 'dns'
    return refused || isUnreadableAnswer(error) ? NONE : FAILED
  }
}
