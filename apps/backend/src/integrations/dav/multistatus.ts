import { XMLParser } from 'fast-xml-parser'

export type XmlNode = Record<string, unknown>

const ARRAY_TAGS = new Set(['comp', 'propstat', 'response'])

const parser = new XMLParser({
  attributeNamePrefix: '@',
  ignoreAttributes: false,
  isArray: (tagName) => ARRAY_TAGS.has(tagName),
  parseAttributeValue: false,
  parseTagValue: false,
  processEntities: false,
  removeNSPrefix: true,
})

const NAMED_ENTITIES: Record<string, string> = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' }

const codePoint = (value: number): string =>
  Number.isInteger(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : ''

/** The parser leaves entities alone, so that a document cannot define its own; these are the ones XML has. */
const decodeEntities = (raw: string): string =>
  raw.replaceAll(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|apos|gt|lt|quot));/gi, (match, hex, decimal, name) => {
    if (hex) return codePoint(Number.parseInt(hex, 16))
    if (decimal) return codePoint(Number.parseInt(decimal, 10))
    return NAMED_ENTITIES[name] ?? match
  })

export const isNode = (value: unknown): value is XmlNode =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const child = (node: unknown, name: string): unknown => (isNode(node) ? node[name] : undefined)

export const children = (node: unknown, name: string): unknown[] => {
  const value = child(node, name)
  return Array.isArray(value) ? value : []
}

export const text = (value: unknown): string | undefined => {
  if (typeof value === 'string') return decodeEntities(value).trim() || undefined
  return isNode(value) ? text(value['#text']) : undefined
}

/** A property the collection lacks comes back empty in a propstat of its own with status 404. */
export const foundProperties = (response: unknown): XmlNode =>
  Object.assign(
    {},
    ...children(response, 'propstat')
      .filter((propstat) => / 200(?: |$)/.test(text(child(propstat, 'status')) ?? ''))
      .map((propstat) => child(propstat, 'prop'))
      .filter(isNode),
  )

export const decodedPath = (path: string): string | undefined => {
  try {
    return decodeURIComponent(path)
  } catch {
    return undefined
  }
}

/** The href's path below the home, decoded; undefined when it leads anywhere else. */
export const pathBelow = (href: string, homePath: string): string | undefined => {
  const path = decodedPath(href)
  const home = decodedPath(homePath)
  if (path === undefined || home === undefined || /[?#]/.test(href)) return undefined
  if (!path.startsWith(home) || path.split(/[/\\]/).some((segment) => segment === '..')) return undefined
  return path.slice(home.length).replace(/\/+$/, '') || undefined
}

/** The `response` elements of a WebDAV multistatus document; null when it is anything else. */
export const multistatusResponses = (xml: string): unknown[] | null => {
  let document: unknown
  try {
    document = parser.parse(xml)
  } catch {
    return null
  }
  return isNode(document) && 'multistatus' in document ? children(document.multistatus, 'response') : null
}
