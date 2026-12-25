import { describe, expect, test } from 'vitest'

import { CALENDAR_HOME_XML, calendarResponse, HOME_PATH, multistatus } from './calendar-home.fixtures.ts'
import { parseCalendarHome } from './calendar-home.ts'

const parseOne = (calendar: Parameters<typeof calendarResponse>[0], homePath = HOME_PATH) =>
  parseCalendarHome(multistatus(calendarResponse(calendar)), homePath)

describe('parseCalendarHome', () => {
  test('lists the calendars with events, and nothing else of the home', () => {
    expect(parseCalendarHome(CALENDAR_HOME_XML, HOME_PATH)).toEqual([
      {
        color: '#00679e',
        ctag: 'http://sabre.io/ns/sync/2',
        display_name: 'Personal',
        href: '/remote.php/dav/calendars/alice/personal/',
      },
      {
        color: '#E9D859',
        ctag: 'http://sabre.io/ns/sync/2',
        display_name: 'Contact birthdays',
        href: '/remote.php/dav/calendars/alice/contact_birthdays/',
      },
      {
        color: '#FF7A66',
        ctag: 'http://sabre.io/ns/sync/41',
        display_name: 'Family & friends 🎂 (Bob)',
        href: '/remote.php/dav/calendars/alice/family_shared_by_bob%40example.org/',
      },
    ])
  })

  test('a calendar without a name is called by its path, and an odd colour is left out', () => {
    expect(
      parseOne({
        color: '<x1:calendar-color xmlns:x1="http://apple.com/ns/ical/">red</x1:calendar-color>',
        ctag: '',
        href: `${HOME_PATH}my%20calendar/`,
        name: '',
      }),
    ).toEqual([{ display_name: 'my calendar', href: `${HOME_PATH}my%20calendar/` }])
  })

  test('the home is compared decoded', () => {
    const href = '/cloud/remote.php/dav/calendars/alice@example.org/work/'
    expect(
      parseOne({ href, name: 'Work' }, '/cloud/remote.php/dav/calendars/alice%40example.org/'),
    ).toHaveLength(1)
  })

  test.each([
    '/remote.php/dav/calendars/bob/personal/',
    '/remote.php/dav/calendars/alice/../bob/personal/',
    '/remote.php/dav/calendars/alice/%2e%2e/bob/personal/',
    '/remote.php/dav/calendars/alice/..%2fbob/',
    '/remote.php/dav/calendars/alice/..\\bob/',
    '/remote.php/dav/calendars/alice/personal/?x=1',
    '/remote.php/dav/calendars/alice/personal/#x',
    '/remote.php/dav/calendars/alice/%zz/',
    'https://other.example.org/remote.php/dav/calendars/alice/personal/',
    HOME_PATH,
  ])('leaves out a calendar at %s', (href) => {
    expect(parseOne({ href, name: 'Elsewhere' })).toEqual([])
  })

  test('an empty home is an empty list, but another document is an error', () => {
    expect(parseCalendarHome(multistatus(''), HOME_PATH)).toEqual([])
    for (const body of ['', 'not xml', '<html><body>Log in</body></html>']) {
      expect(() => parseCalendarHome(body, HOME_PATH), body).toThrow(
        'Nextcloud did not answer with a list of calendars',
      )
    }
  })
})
