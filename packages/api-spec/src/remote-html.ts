/**
 * The class names remote fediverse HTML may carry. The web app has global classes that cover the
 * page (`.modal-overlay`), so a remote post keeps only the ones fediverse servers put on mentions,
 * hashtags and shortened links, and those Aurboda's own posts carry.
 */
export const REMOTE_HTML_CLASSES = [
  'mention',
  'hashtag',
  'ellipsis',
  'invisible',
  'quote-inline',
  'h-card',
  'u-url',
] as const

const remoteHtmlClasses: ReadonlySet<string> = new Set(REMOTE_HTML_CLASSES)

/** A `class` attribute's value reduced to `REMOTE_HTML_CLASSES`; empty when none is left. */
export const keepRemoteClasses = (value: string): string =>
  value
    .split(/\s+/)
    .filter((name) => remoteHtmlClasses.has(name))
    .join(' ')
