import { keepRemoteClasses } from '@aurboda/api-spec'
import DOMPurify, { type DOMPurify as Purifier } from 'dompurify'

const filterClasses =
  (keep: (value: string) => string) =>
  (node: Element): void => {
    const value = node.getAttribute('class')
    if (value === null) return
    const kept = keep(value)
    if (kept === '') node.removeAttribute('class')
    else node.setAttribute('class', kept)
  }

/** The `afterSanitizeAttributes` step that leaves only the known remote classes on a node. */
export const filterRemoteClasses = filterClasses(keepRemoteClasses)

/** The same for markdown rendered here, whose fenced code `marked` gives a `language-*` class. */
export const filterMarkdownClasses = filterClasses((value) =>
  value
    .split(/\s+/)
    .filter((name) => name.startsWith('language-') || keepRemoteClasses(name) !== '')
    .join(' '),
)

// What the backend's inbound `sanitizeRemoteHtml` stores, plus h5/h6: a challenge thread also
// serves this server's own comments, whose sanitiser keeps those.
const NOTE_CONFIG = {
  ALLOW_ARIA_ATTR: false,
  ALLOW_DATA_ATTR: false,
  ALLOWED_ATTR: ['href', 'rel', 'target', 'class', 'translate', 'start'],
  ALLOWED_TAGS: [
    'p',
    'br',
    'a',
    'span',
    'em',
    'strong',
    'b',
    'i',
    'del',
    's',
    'u',
    'pre',
    'code',
    'blockquote',
    'ul',
    'ol',
    'li',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
  ],
  // DOMPurify's default pattern with the schemes cut to http(s) and mailto.
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
}

// What the backend's outbound `sanitizeArticleHtml` keeps.
const ARTICLE_CONFIG = {
  ...NOTE_CONFIG,
  ALLOWED_ATTR: [...NOTE_CONFIG.ALLOWED_ATTR, 'src', 'alt', 'title', 'colspan', 'rowspan', 'scope'],
  ALLOWED_TAGS: [
    ...NOTE_CONFIG.ALLOWED_TAGS,
    'hr',
    'img',
    'table',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    'td',
    'th',
  ],
}

/** `note` is what a post from another server may hold, `article` adds images, tables and `hr`. */
export type StoredHtmlProfile = 'article' | 'note'

const configs = { article: ARTICLE_CONFIG, note: NOTE_CONFIG }

// DOMPurify lets a `data:` URL through on an `<img>` whatever ALLOWED_URI_REGEXP says.
const dropDataImage = (node: Element): void => {
  if (/^\s*data:/i.test(node.getAttribute('src') ?? '')) node.removeAttribute('src')
}

// Its own instance, because DOMPurify hooks are global to an instance. Created on first use:
// DOMPurify needs a window.
let purifier: Purifier | undefined
const storedHtmlPurifier = (): Purifier => {
  if (!purifier) {
    purifier = DOMPurify(window)
    purifier.addHook('afterSanitizeAttributes', filterRemoteClasses)
    purifier.addHook('afterSanitizeAttributes', dropDataImage)
  }
  return purifier
}

/**
 * Sanitise post HTML the backend already sanitised when it stored it, so a row stored under older
 * rules is shown under today's.
 */
export const sanitizeStoredHtml = (html: string, profile: StoredHtmlProfile = 'note'): string =>
  storedHtmlPurifier().sanitize(html, configs[profile])
