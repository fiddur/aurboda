import {
  child,
  foundProperties,
  isNode,
  multistatusResponses,
  pathBelow,
  text,
  type XmlNode,
} from '../dav/multistatus.ts'

export interface ListedAddressBook {
  /** The collection's path as the server gave it, percent-encoding untouched. */
  href: string
  display_name: string
  /** Changes whenever a card in the address book does. */
  ctag?: string
}

export const ADDRESSBOOK_HOME_PROPFIND = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/">
  <d:prop>
    <d:resourcetype/>
    <d:displayname/>
    <cs:getctag/>
  </d:prop>
</d:propfind>`

/** Asks for the properties that are read only; a server may send whole cards all the same. */
export const ADDRESSBOOK_CARDS_REPORT = `<?xml version="1.0" encoding="utf-8"?>
<card:addressbook-query xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav">
  <d:prop>
    <d:getetag/>
    <card:address-data>
      <card:prop name="UID"/><card:prop name="FN"/><card:prop name="N"/><card:prop name="BDAY"/>
      <card:prop name="ANNIVERSARY"/><card:prop name="X-ANNIVERSARY"/>
      <card:prop name="X-ABDATE"/><card:prop name="X-ABLABEL"/>
    </card:address-data>
  </d:prop>
</card:addressbook-query>`

const isAddressBook = ({ resourcetype }: XmlNode): boolean =>
  isNode(resourcetype) && 'addressbook' in resourcetype

const toAddressBook = (response: unknown, homePath: string): ListedAddressBook[] => {
  const href = text(child(response, 'href'))
  const name = href && pathBelow(href, homePath)
  if (!href || !name) return []
  const properties = foundProperties(response)
  if (!isAddressBook(properties)) return []
  const ctag = text(properties.getctag)
  return [
    {
      display_name: text(properties.displayname) ?? name.split('/').at(-1) ?? name,
      href,
      ...(ctag && { ctag }),
    },
  ]
}

/** The address books in a CardDAV home, from its `PROPFIND` answer; null when that is something else. */
export const parseAddressBookHome = (xml: string, homePath: string): ListedAddressBook[] | null =>
  multistatusResponses(xml)?.flatMap((response) => toAddressBook(response, homePath)) ?? null

/** The vCard texts in an address book, from its `REPORT` answer; null when that is something else. */
export const parseAddressBookCards = (xml: string, bookPath: string): string[] | null =>
  multistatusResponses(xml)?.flatMap((response) => {
    const href = text(child(response, 'href'))
    if (!href || !pathBelow(href, bookPath)) return []
    return text(foundProperties(response)['address-data']) ?? []
  }) ?? null
