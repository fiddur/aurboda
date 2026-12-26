import type { LinkCardResult } from '../central-link-cards.ts'

import { fetchFollowingRedirects } from '../follow-redirects.ts'
import { type GuardedFetch, isUnreadableAnswer } from '../guarded-fetch.ts'
import { SafeFetchError } from '../safe-fetch.ts'
import { parseHead } from './parse-head.ts'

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

/**
 * Reads the page at `url` for its preview. `fetch` follows no redirect and refuses addresses that
 * are not public, so every hop goes through that check.
 */
export const fetchLinkCard = async (
  url: string,
  { fetch }: { fetch: GuardedFetch },
): Promise<LinkCardResult> => {
  try {
    const page = await fetchFollowingRedirects(url, { fetch, headers: REQUEST_HEADERS })
    return page ? await cardFrom(page.response, page.url) : NONE
  } catch (error) {
    const refused = error instanceof SafeFetchError && error.code !== 'dns'
    return refused || isUnreadableAnswer(error) ? NONE : FAILED
  }
}
