import { describe, expect, test } from 'vitest'

import {
  ADDRESSBOOK_CARDS_XML,
  ADDRESSBOOK_HOME_XML,
  addressBookResponse,
  ANNA_CARD,
  APPLE_CARD,
  BOOK_PATH,
  cardResponse,
  crlf,
  ERIK_CARD,
  HOME_PATH,
  multistatus,
} from './addressbook.fixtures.ts'
import { parseAddressBookCards, parseAddressBookHome } from './addressbook.ts'

const NOT_A_LIST = ['', 'not xml', '<html><body>Log in</body></html>']

describe('parseAddressBookHome', () => {
  test('lists every address book, and not the home itself', () => {
    expect(parseAddressBookHome(ADDRESSBOOK_HOME_XML, HOME_PATH)).toEqual([
      { ctag: '6', display_name: 'Contacts', href: BOOK_PATH },
      { ctag: '1', display_name: 'Accounts', href: `${HOME_PATH}z-server-generated--system/` },
      {
        ctag: 'http://sabre.io/ns/sync/0',
        display_name: 'Recently contacted',
        href: `${HOME_PATH}z-app-generated--contactsinteraction--recent/`,
      },
    ])
  })

  test('one without a name is called by its path', () => {
    const xml = multistatus(addressBookResponse({ ctag: '', href: `${HOME_PATH}my%20friends/`, name: '' }))
    expect(parseAddressBookHome(xml, HOME_PATH)).toEqual([
      { display_name: 'my friends', href: `${HOME_PATH}my%20friends/` },
    ])
  })

  test.each([
    '/remote.php/dav/addressbooks/users/bob/contacts/',
    `${HOME_PATH}../bob/contacts/`,
    'https://other.example.org/remote.php/dav/addressbooks/users/alice/contacts/',
  ])('leaves out an address book at %s', (href) => {
    const xml = multistatus(addressBookResponse({ ctag: '1', href, name: 'Elsewhere' }))
    expect(parseAddressBookHome(xml, HOME_PATH)).toEqual([])
  })

  test('an empty home is an empty list, but another document is none', () => {
    expect(parseAddressBookHome(multistatus(''), HOME_PATH)).toEqual([])
    for (const body of NOT_A_LIST) expect(parseAddressBookHome(body, HOME_PATH), body).toBeNull()
  })
})

describe('parseAddressBookCards', () => {
  test('gives the vCards as they were before the XML', () => {
    expect(parseAddressBookCards(ADDRESSBOOK_CARDS_XML, BOOK_PATH)).toEqual(
      [ANNA_CARD, APPLE_CARD, ERIK_CARD].map((card) => crlf(card).trim()),
    )
  })

  test('leaves out a card of another address book, and one without data', () => {
    const xml = multistatus(
      cardResponse(`${HOME_PATH}other/anna.vcf`, ANNA_CARD) +
        `<d:response><d:href>${BOOK_PATH}gone.vcf</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`,
    )
    expect(parseAddressBookCards(xml, BOOK_PATH)).toEqual([])
  })

  test('an empty address book is an empty list, but another document is none', () => {
    expect(parseAddressBookCards(multistatus(''), BOOK_PATH)).toEqual([])
    for (const body of NOT_A_LIST) expect(parseAddressBookCards(body, BOOK_PATH), body).toBeNull()
  })
})
