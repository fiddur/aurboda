import { Parser } from 'htmlparser2'

import type { LinkCardFields } from '../central-link-cards.ts'

import { MAX_LINK_URL_LENGTH } from './pick-link.ts'

const MAX_TITLE = 200
const MAX_DESCRIPTION = 400
const MAX_SITE_NAME = 100
const MAX_IMAGE_SIDE = 10_000

const CHARSET_SCAN_BYTES = 1024
const PARSE_CHUNK_CHARS = 8192

/** The `charset` parameter of a `Content-Type`, whether from the header or a `<meta http-equiv>`. */
const charsetOf = (contentType: string | null | undefined): string | null => {
  const parameter = contentType
    ?.split(';')
    .slice(1)
    .map((part) => part.trim())
    .find((part) => part.toLowerCase().startsWith('charset='))
  return parameter?.slice('charset='.length).replaceAll(/["']/g, '').trim() || null
}

const declaredCharset = (bytes: Uint8Array): string | null => {
  let declared: string | null = null
  const parser = new Parser({
    onopentag: (name, attributes) => {
      if (name !== 'meta' || declared != null) return
      const isContentType = attributes['http-equiv']?.toLowerCase() === 'content-type'
      declared = attributes.charset?.trim() || (isContentType ? charsetOf(attributes.content) : null)
    },
  })
  parser.end(new TextDecoder('latin1').decode(bytes.subarray(0, CHARSET_SCAN_BYTES)))
  // A declaration that could be read as ASCII is not in UTF-16, whatever it says (HTML standard).
  return declared != null && /^utf-?16/i.test(declared) ? 'utf-8' : declared
}

const decode = (bytes: Uint8Array, charset: string | null): string => {
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes)
  }
}

/** The text of an HTML page, in the charset its `Content-Type` or else a `<meta>` names, or UTF-8. */
export const decodeHtml = (bytes: Uint8Array, contentType: string | null): string =>
  decode(bytes, charsetOf(contentType) ?? declaredCharset(bytes))

interface HeadTags {
  meta: ReadonlyMap<string, string>
  title: string
}

const readHead = (html: string): HeadTags => {
  const meta = new Map<string, string>()
  let title = ''
  let inTitle = false
  let titleRead = false
  let done = false
  const parser = new Parser({
    onclosetag: (name) => {
      if (name === 'head') done = true
      if (name === 'title' && inTitle) {
        inTitle = false
        titleRead = title.trim() !== ''
      }
    },
    onopentag: (name, attributes) => {
      if (name === 'body') done = true
      if (done) return
      if (name === 'title') inTitle = !titleRead
      if (name !== 'meta') return
      const content = attributes.content?.trim()
      if (!content) return
      for (const key of [attributes.property, attributes.name]) {
        const tag = key?.trim().toLowerCase()
        if (tag && !meta.has(tag)) meta.set(tag, content)
      }
    },
    ontext: (text) => {
      if (inTitle && !done) title += text
    },
  })
  for (let start = 0; start < html.length && !done; start += PARSE_CHUNK_CHARS) {
    parser.write(html.slice(start, start + PARSE_CHUNK_CHARS))
  }
  parser.end()
  return { meta, title }
}

/** Characters that turn the direction of the text around them, which a title could use to read as another. */
const DIRECTION_MARKS = /[\u202A-\u202E\u2066-\u2069]/g

const plainText = (value: string | undefined, max: number): string | null => {
  const text = value
    ?.replaceAll(/[^\P{Cc}\s]/gu, '')
    .replaceAll(DIRECTION_MARKS, '')
    .replaceAll(/\s+/g, ' ')
    .trim()
  if (!text) return null
  const characters = [...text]
  if (characters.length <= max) return text
  return `${characters
    .slice(0, max - 1)
    .join('')
    .trimEnd()}…`
}

const imageUrl = (raw: string | undefined, base: string): string | null => {
  if (!raw || !URL.canParse(raw, base)) return null
  const url = new URL(raw, base)
  return url.protocol === 'https:' && url.href.length <= MAX_LINK_URL_LENGTH ? url.href : null
}

const imageSide = (raw: string | undefined): number | null => {
  const side = raw && /^\d+$/.test(raw) ? Number(raw) : 0
  return side >= 1 && side <= MAX_IMAGE_SIDE ? side : null
}

const imageFields = (
  meta: ReadonlyMap<string, string>,
  base: string,
): Pick<LinkCardFields, 'image_height' | 'image_url' | 'image_width'> => {
  const image_url = imageUrl(
    meta.get('og:image:secure_url') ??
      meta.get('og:image:url') ??
      meta.get('og:image') ??
      meta.get('twitter:image'),
    base,
  )
  const width = imageSide(meta.get('og:image:width'))
  const height = imageSide(meta.get('og:image:height'))
  const sized = image_url != null && width != null && height != null
  return { image_height: sized ? height : null, image_url, image_width: sized ? width : null }
}

/** What the page's site calls itself, else the page's `<title>`, as plain text of at most `max` characters. */
export const parseSiteName = (bytes: Uint8Array, contentType: string | null, max: number): string | null => {
  const { meta, title } = readHead(decodeHtml(bytes, contentType))
  return plainText(meta.get('og:site_name'), max) ?? plainText(title, max)
}

/**
 * The preview an HTML page's `<head>` describes: Open Graph tags, then Twitter's, then the plain
 * ones. Null when it has no title. Every field is plain text; `finalUrl` is where the page was
 * found after redirects, against which a relative picture is resolved.
 */
export const parseHead = (
  bytes: Uint8Array,
  contentType: string | null,
  finalUrl: string,
): LinkCardFields | null => {
  const { meta, title: pageTitle } = readHead(decodeHtml(bytes, contentType))
  const title = plainText(meta.get('og:title') ?? meta.get('twitter:title') ?? pageTitle, MAX_TITLE)
  if (title == null) return null
  return {
    ...imageFields(meta, finalUrl),
    description: plainText(
      meta.get('og:description') ?? meta.get('twitter:description') ?? meta.get('description'),
      MAX_DESCRIPTION,
    ),
    site_name: plainText(meta.get('og:site_name'), MAX_SITE_NAME),
    title,
  }
}
