const PROPERTIES = `<d:displayname/><cs:getctag/><cal:supported-calendar-component-set/><x1:calendar-color xmlns:x1="http://apple.com/ns/ical/"/><x2:deleted-at xmlns:x2="http://nextcloud.com/ns"/>`

const propstat = (properties: string, status: string) =>
  `<d:propstat><d:prop>${properties}</d:prop><d:status>HTTP/1.1 ${status}</d:status></d:propstat>`

/** A collection that has nothing but a resource type, as the home and the scheduling boxes do. */
const bare = (href: string, type: string) =>
  `<d:response><d:href>${href}</d:href>${propstat(`<d:resourcetype><d:collection/>${type}</d:resourcetype>`, '200 OK')}${propstat(PROPERTIES, '404 Not Found')}</d:response>`

const NOT_DELETED = '<x2:deleted-at xmlns:x2="http://nextcloud.com/ns"/>'

const calendar = ({
  color = '<x1:calendar-color xmlns:x1="http://apple.com/ns/ical/">#00679e</x1:calendar-color>',
  components = '<cal:comp name="VEVENT"/>',
  ctag = 'http://sabre.io/ns/sync/2',
  found = '',
  href,
  missing = NOT_DELETED,
  name,
  type = '<cal:calendar/>',
}: {
  color?: string
  components?: string
  ctag?: string
  found?: string
  href: string
  missing?: string
  name: string
  type?: string
}) =>
  `<d:response><d:href>${href}</d:href>${propstat(
    `<d:resourcetype><d:collection/>${type}</d:resourcetype><d:displayname>${name}</d:displayname><cs:getctag>${ctag}</cs:getctag><cal:supported-calendar-component-set>${components}</cal:supported-calendar-component-set>${color}${found}`,
    '200 OK',
  )}${missing ? propstat(missing, '404 Not Found') : ''}</d:response>`

export const multistatus = (responses: string) => `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns" xmlns:cal="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">${responses}</d:multistatus>`

export const HOME_PATH = '/remote.php/dav/calendars/alice/'

/**
 * The home, personal, contact_birthdays, inbox, outbox and trashbin are as a Nextcloud 35 answered; the
 * others are made up in the same shape.
 */
export const CALENDAR_HOME_XML = multistatus(
  [
    bare(HOME_PATH, ''),
    calendar({ href: `${HOME_PATH}personal/`, name: 'Personal' }),
    calendar({
      color: '<x1:calendar-color xmlns:x1="http://apple.com/ns/ical/">#E9D859</x1:calendar-color>',
      href: `${HOME_PATH}contact_birthdays/`,
      name: 'Contact birthdays',
    }),
    calendar({
      color: '<x1:calendar-color xmlns:x1="http://apple.com/ns/ical/">#FF7A66FF</x1:calendar-color>',
      components: '<cal:comp name="VEVENT"/><cal:comp name="VTODO"/>',
      ctag: 'http://sabre.io/ns/sync/41',
      href: `${HOME_PATH}family_shared_by_bob%40example.org/`,
      name: 'Family &amp; friends &#x1F382; (Bob)',
    }),
    calendar({
      href: `${HOME_PATH}holidays/`,
      name: 'Holidays',
      type: '<cs:subscribed/>',
    }),
    calendar({ components: '<cal:comp name="VTODO"/>', href: `${HOME_PATH}tasks/`, name: 'Tasks' }),
    calendar({
      found: '<x2:deleted-at xmlns:x2="http://nextcloud.com/ns">2026-05-30T08:00:00+00:00</x2:deleted-at>',
      href: `${HOME_PATH}old/`,
      missing: '',
      name: 'Old',
    }),
    bare(`${HOME_PATH}inbox/`, '<cal:schedule-inbox/>'),
    bare(`${HOME_PATH}outbox/`, '<cal:schedule-outbox/>'),
    bare(`${HOME_PATH}trashbin/`, '<x2:trash-bin xmlns:x2="http://nextcloud.com/ns"/>'),
  ].join(''),
)

export const calendarResponse = calendar
