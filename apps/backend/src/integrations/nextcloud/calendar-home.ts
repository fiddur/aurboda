import {
  child,
  children,
  foundProperties,
  isNode,
  multistatusResponses,
  pathBelow,
  text,
  type XmlNode,
} from '../dav/multistatus.ts'
import { NextcloudApiError } from './errors.ts'

export interface ListedCalendar {
  /** The collection's path as Nextcloud gave it, percent-encoding untouched. */
  href: string
  display_name: string
  color?: string
  /** Changes whenever anything in the calendar does. */
  ctag?: string
}

const holdsEvents = (properties: XmlNode): boolean =>
  children(properties['supported-calendar-component-set'], 'comp').some(
    (comp) => child(comp, '@name') === 'VEVENT',
  )

const isCalendar = (properties: XmlNode): boolean => {
  const { resourcetype } = properties
  return isNode(resourcetype) && 'calendar' in resourcetype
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
  const responses = multistatusResponses(xml)
  if (!responses) throw new NextcloudApiError('Nextcloud did not answer with a list of calendars')
  return responses.flatMap((response) => toCalendar(response, homePath))
}
