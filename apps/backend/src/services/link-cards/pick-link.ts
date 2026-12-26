import { Parser } from 'htmlparser2'

export const MAX_LINK_URL_LENGTH = 2000

export interface LinkCardSource {
  content: string
  images?: readonly unknown[] | null
  structured?: unknown
  url?: string | null
  object_uri?: string | null
  actor_uri?: string | null
  /** A received post's audience: `private` is followers only or a direct message, absent is unknown. */
  visibility?: string | null
  mentions_me?: boolean | null
}

/**
 * A post sent in private that mentions its reader is, or may be, a direct message. Its link can be
 * one meant for the reader alone to open, once, so the server does not open it.
 */
const mayBeDirectMessage = ({ mentions_me, visibility }: LinkCardSource): boolean =>
  mentions_me === true && (visibility == null || visibility === 'private')

/** Mentions, hashtags and microformat links to the author: links to people and lists, not pages. */
const NOT_A_PAGE = new Set(['mention', 'hashtag', 'u-url', 'h-card'])

const tokens = (value: string | undefined): string[] => value?.toLowerCase().split(/\s+/) ?? []

const parseUrl = (raw: string): URL | null => {
  try {
    return new URL(raw)
  } catch {
    return null
  }
}

const withoutFragment = (url: URL): string => {
  const copy = new URL(url)
  copy.hash = ''
  return copy.href
}

const normalizedPageUrl = (href: string): string | null => {
  const url = parseUrl(href)
  if (url?.protocol !== 'https:' || url.username !== '' || url.password !== '') return null
  return url.href.length > MAX_LINK_URL_LENGTH ? null : withoutFragment(url)
}

/**
 * The page a post's preview card is about, as Mastodon picks it: the first https link in its text
 * that is not a mention, a hashtag, a quoted post's address, the post itself or its author. None
 * when the post has pictures or a native render, or may be a direct message. The URL is normalised
 * (no fragment) and keys the stored card.
 */
export const previewUrlOf = (source: LinkCardSource): string | null => {
  if ((source.images?.length ?? 0) > 0 || source.structured != null) return null
  if (mayBeDirectMessage(source)) return null
  const own = new Set(
    [source.url, source.object_uri, source.actor_uri].flatMap((raw) => {
      const url = raw ? parseUrl(raw) : null
      return url ? [withoutFragment(url)] : []
    }),
  )
  let found: string | null = null
  const openElements: { quote: boolean }[] = []
  const parser = new Parser({
    onclosetag: () => {
      openElements.pop()
    },
    onopentag: (name, { class: classes, href, rel }) => {
      const names = tokens(classes)
      openElements.push({ quote: names.includes('quote-inline') })
      if (found != null || name !== 'a' || !href) return
      if (names.some((value) => NOT_A_PAGE.has(value)) || tokens(rel).includes('tag')) return
      if (openElements.some(({ quote }) => quote)) return
      const url = normalizedPageUrl(href)
      if (url != null && !own.has(url)) found = url
    },
  })
  parser.end(source.content)
  return found
}
