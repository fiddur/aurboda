export const HOME_PATH = '/remote.php/dav/addressbooks/users/alice/'
export const BOOK_PATH = `${HOME_PATH}contacts/`

export const multistatus = (responses: string) => `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns" xmlns:card="urn:ietf:params:xml:ns:carddav" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">${responses}</d:multistatus>`

export const addressBookResponse = ({ ctag, href, name }: { ctag: string; href: string; name: string }) =>
  `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><card:addressbook/></d:resourcetype><d:displayname>${name}</d:displayname><x1:getctag xmlns:x1="http://calendarserver.org/ns/">${ctag}</x1:getctag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`

/** As a Nextcloud 35 answered. */
export const ADDRESSBOOK_HOME_XML = multistatus(
  [
    `<d:response><d:href>${HOME_PATH}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat><d:propstat><d:prop><d:displayname/><x1:getctag xmlns:x1="http://calendarserver.org/ns/"/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>`,
    addressBookResponse({ ctag: '6', href: BOOK_PATH, name: 'Contacts' }),
    addressBookResponse({ ctag: '1', href: `${HOME_PATH}z-server-generated--system/`, name: 'Accounts' }),
    addressBookResponse({
      ctag: 'http://sabre.io/ns/sync/0',
      href: `${HOME_PATH}z-app-generated--contactsinteraction--recent/`,
      name: 'Recently contacted',
    }),
  ].join(''),
)

export const ANNA_CARD = `BEGIN:VCARD
VERSION:3.0
PRODID:-//Sabre//Sabre VObject 4.5.6//EN
UID:uid-anna-1
FN:Anna Lind
N:Lind;Anna;;;
BDAY:19900412
ITEM1.X-ABDATE;VALUE=DATE-AND-OR-TIME:20150620
ITEM1.X-ABLABEL:_$!<Anniversary>!$_
X-ANNIVERSARY;VALUE=DATE-AND-OR-TIME:20150620
END:VCARD
`

export const ERIK_CARD = `BEGIN:VCARD
VERSION:3.0
UID:uid-erik-2
FN:Érik Åström
N:Åström;Érik;;;
BDAY;VALUE=DATE:--0704
X-ANNIVERSARY:2001-09-01
ITEM1.X-ABDATE;TYPE=pref:2010-06-15
ITEM2.X-ABDATE:2019-03-02
ITEM1.X-ABLABEL:_$!<Anniversary>!$_
ITEM2.X-ABLABEL:First met
END:VCARD
`

export const APPLE_CARD = `BEGIN:VCARD
VERSION:3.0
UID:uid-apple-3
FN:Omit Year
BDAY;X-APPLE-OMIT-YEAR=1604:1604-02-29
END:VCARD
`

export const crlf = (text: string) => text.replaceAll('\n', '\r\n')

const encoded = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\n', '&#13;\n')

export const cardResponse = (href: string, card: string) =>
  `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:getetag>&quot;678cd06f75527c2a9f8f87b82d6fe8e3&quot;</d:getetag><card:address-data>${encoded(card)}</card:address-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`

/** As a Nextcloud 35 answered. */
export const ADDRESSBOOK_CARDS_XML = multistatus(
  [
    cardResponse(`${BOOK_PATH}anna.vcf`, ANNA_CARD),
    cardResponse(`${BOOK_PATH}apple.vcf`, APPLE_CARD),
    cardResponse(`${BOOK_PATH}erik.vcf`, ERIK_CARD),
  ].join(''),
)
