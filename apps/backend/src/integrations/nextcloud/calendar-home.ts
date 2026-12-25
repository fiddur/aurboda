import { XMLParser } from 'fast-xml-parser'

import { NextcloudApiError } from './errors.ts'

export interface ListedCalendar {
  /** The collection's path as Nextcloud gave it, percent-encoding untouched. */
  href: string
  display_name: string
  color?: string
  /** Changes whenever anything in the calendar does. */
  ctag?: string
}

type XmlNode = Record<string, unknown>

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

const isNode = (value: unknown): value is XmlNode =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const child = (node: unknown, name: string): unknown => (isNode(node) ? node[name] : undefined)

const children = (node: unknown, name: string): unknown[] => {
  const value = child(node, name)
  return Array.isArray(value) ? value : []
}

const text = (value: unknown): string | undefined => {
  if (typeof value === 'string') return decodeEntities(value).trim() || undefined
  return isNode(value) ? text(value['#text']) : undefined
}

/** A property the collection lacks comes back empty in a propstat of its own with status 404. */
const foundProperties = (response: unknown): XmlNode =>
  Object.assign(
    {},
    ...children(response, 'propstat')
      .filter((propstat) => / 200(?: |$)/.test(text(child(propstat, 'status')) ?? ''))
      .map((propstat) => child(propstat, 'prop'))
      .filter(isNode),
  )

const holdsEvents = (properties: XmlNode): boolean =>
  children(properties['supported-calendar-component-set'], 'comp').some(
    (comp) => child(comp, '@name') === 'VEVENT',
  )

const isCalendar = (properties: XmlNode): boolean => {
  const { resourcetype } = properties
  return isNode(resourcetype) && 'calendar' in resourcetype
}

const decoded = (path: string): string | undefined => {
  try {
    return decodeURIComponent(path)
  } catch {
    return undefined
  }
}

/** The href's path below the home, decoded; undefined when it leads anywhere else. */
const pathBelow = (href: string, homePath: string): string | undefined => {
  const path = decoded(href)
  const home = decoded(homePath)
  if (path === undefined || home === undefined || /[?#]/.test(href)) return undefined
  if (!path.startsWith(home) || path.split(/[/\\]/).some((segment) => segment === '..')) return undefined
  return path.slice(home.length).replace(/\/+$/, '') || undefined
}

const colorOf = (value: unknown): string | undefined =>
  /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.exec(text(value) ?? '')?.[0].slice(0, 7)

const toCalendar = (response: unknown, homePath: string): ListedCalendar[] => {
  const href = text(child(response, 'href'))
  const name = href && pathBelow(href, homePath)
  if (!href || !name) return []
  const properties = foundProperties(response)
  if (!isCalendar(properties) || !holdsEvents(properties) || text(properties['deleted-at'])) return []
  const color = colorOf(properties['calendar-color'])
  const ctag = text(properties.getctag)
  return [
    {
      display_name: text(properties.displayname) ?? name.split('/').at(-1) ?? name,
      href,
      ...(color && { color }),
      ...(ctag && { ctag }),
    },
  ]
}

/** The calendars with events in a CalDAV calendar home, from its `PROPFIND` answer. */
export const parseCalendarHome = (xml: string, homePath: string): ListedCalendar[] => {
  let document: unknown
  try {
    document = parser.parse(xml)
  } catch {
    document = undefined
  }
  if (!isNode(document) || !('multistatus' in document)) {
    throw new NextcloudApiError('Nextcloud did not answer with a list of calendars')
  }
  return children(document.multistatus, 'response').flatMap((response) => toCalendar(response, homePath))
}
