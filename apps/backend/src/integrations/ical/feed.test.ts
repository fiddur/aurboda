import { describe, expect, test, vi } from 'vitest'

import { googleIcs, nextcloudIcs, outlookIcs } from './feed.fixtures.ts'
import { type CalendarFeed, type FeedUid, parseCalendarFeed, removedExternalIds } from './feed.ts'

const NOW = new Date('2025-06-01T00:00:00Z')

const vevent = (lines: string): string => `BEGIN:VEVENT\n${lines.trim()}\nEND:VEVENT`
const calendarOf = (...vevents: string[]): string =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', ...vevents.map(vevent), 'END:VCALENDAR'].join('\n')
const parse = (...vevents: string[]): CalendarFeed => parseCalendarFeed(calendarOf(...vevents), NOW)

const times = (feed: CalendarFeed): string[] =>
  feed.events.map(
    ({ external_id, start, end, summary }) =>
      `${external_id} ${start.toISOString()} ${end?.toISOString()} ${summary}`,
  )
const ids = (feed: CalendarFeed): string[] => feed.events.map(({ external_id }) => external_id)
const rawIn = (feed: CalendarFeed, externalId: string) =>
  feed.raw_events.find(({ external_id }) => external_id === externalId)

const weekly = (uid: string, dates: ('03-10' | '03-24' | '03-31' | '04-07' | '04-14')[]): string[] =>
  dates.map((date) => {
    const hour = date < '03-30' ? 8 : 7
    const key = `2025-${date}T0${hour}:00:00.000Z`
    return date === '03-31'
      ? `${uid}/${key} 2025-04-01T11:00:00.000Z 2025-04-01T12:30:00.000Z Planning (moved)`
      : `${uid}/${key} ${key} 2025-${date}T0${hour + 1}:00:00.000Z Planning`
  })

describe('parseCalendarFeed, by provider', () => {
  test('Google: an override listed before its series does not leak into it', () => {
    const feed = parseCalendarFeed(googleIcs, NOW)
    const uid = '4k2v0weekly@google.com'

    expect(times(feed).toSorted()).toEqual([
      ...weekly(uid, ['03-10', '03-24', '03-31', '04-07', '04-14']),
      '7h1single@google.com 2025-03-05T12:00:00.000Z 2025-03-05T13:00:00.000Z Lunch',
    ])
    expect(rawIn(feed, uid)).toMatchObject({ description: 'Plan the week, together', location: undefined })
    expect(rawIn(feed, `${uid}/2025-03-31T07:00:00.000Z`)).toMatchObject({ location: 'Big room' })
    expect(feed.covered_from).toEqual(new Date('2025-03-05T13:00:00Z'))
    expect([...feed.uids]).toEqual(
      expect.arrayContaining([
        [uid, { complete_from: undefined, recurring: true }],
        ['7h1single@google.com', { complete_from: undefined, recurring: false }],
      ]),
    )
    expect(
      feed.raw_events
        .map(({ external_id, recorded_at }) => [external_id, recorded_at.toISOString()])
        .toSorted(),
    ).toEqual([
      [uid, '2025-03-10T08:00:00.000Z'],
      [`${uid}/2025-03-31T07:00:00.000Z`, '2025-04-01T11:00:00.000Z'],
      ['7h1single@google.com', '2025-03-05T12:00:00.000Z'],
    ])
    expect(feed.raw_events.find(({ external_id }) => external_id === uid)?.rrule).toContain('FREQ=WEEKLY')
  })

  test('Outlook: Windows time zones, two dates in one EXDATE, and texts with a language', () => {
    const feed = parseCalendarFeed(outlookIcs, NOW)
    const uid = '040000008200E00074C5B7101A82E008WEEKLY'
    const single = '040000008200E00074C5B7101A82E008SINGLE'

    expect(times(feed)).toEqual(
      expect.arrayContaining([
        ...weekly(uid, ['03-10', '03-24', '03-31', '04-14']),
        `${single} 2025-03-05T12:00:00.000Z 2025-03-05T13:00:00.000Z Lunch`,
      ]),
    )
    expect(feed.events).toHaveLength(5)
    expect(rawIn(feed, uid)).toMatchObject({
      description: 'Plan the week\n',
      location: 'Room 1',
      summary: 'Planning',
    })
    expect(JSON.stringify(feed)).not.toContain('[object Object]')
  })

  test('Nextcloud: the series, and an all-day event every year up to a year ahead', () => {
    const feed = parseCalendarFeed(nextcloudIcs, NOW)

    expect(times(feed)).toEqual(
      expect.arrayContaining([
        ...weekly('0d8f1c52-weekly', ['03-10', '03-24', '03-31', '04-07', '04-14']),
        '5a90e7b1-birthday/2024-01-20 2024-01-20T00:00:00.000Z 2024-01-21T00:00:00.000Z Birthday',
        '5a90e7b1-birthday/2025-01-20 2025-01-20T00:00:00.000Z 2025-01-21T00:00:00.000Z Birthday',
        '5a90e7b1-birthday/2026-01-20 2026-01-20T00:00:00.000Z 2026-01-21T00:00:00.000Z Birthday',
        'c3b7aa04-single 2025-03-05T12:00:00.000Z 2025-03-05T13:00:00.000Z Lunch',
      ]),
    )
    expect(feed.events).toHaveLength(9)
  })
})

describe('parseCalendarFeed, one-off events', () => {
  test('keeps the uid as the external id and carries the texts', () => {
    const feed = parse(`
UID:one
DTSTART:20250115T100000Z
DTEND:20250115T110000Z
SUMMARY:Team Standup
DESCRIPTION:Daily
LOCATION:Room A`)

    expect(feed.events).toEqual([
      {
        end: new Date('2025-01-15T11:00:00Z'),
        external_id: 'one',
        start: new Date('2025-01-15T10:00:00Z'),
        summary: 'Team Standup',
      },
    ])
    expect(rawIn(feed, 'one')).toMatchObject({ description: 'Daily', location: 'Room A' })
  })

  test('all-day events are UTC midnights, a day long when they have no end', () => {
    expect(
      times(
        parse(
          'UID:two-days\nDTSTART;VALUE=DATE:20250120\nDTEND;VALUE=DATE:20250122\nSUMMARY:Trip',
          'UID:no-end\nDTSTART;VALUE=DATE:20251026\nSUMMARY:Holiday',
        ),
      ),
    ).toEqual([
      'two-days 2025-01-20T00:00:00.000Z 2025-01-22T00:00:00.000Z Trip',
      'no-end 2025-10-26T00:00:00.000Z 2025-10-27T00:00:00.000Z Holiday',
    ])
  })

  test('skips events without uid, without title and cancelled ones, which still count as in the feed', () => {
    const feed = parse(
      'UID:no-title\nDTSTART:20250115T100000Z',
      'DTSTART:20250115T100000Z\nSUMMARY:No uid',
      'UID:cancelled\nDTSTART:20250110T100000Z\nSUMMARY:Off\nSTATUS:CANCELLED',
      'UID:kept\nDTSTART:20250116T100000Z\nSUMMARY:Kept',
    )

    expect(ids(feed)).toEqual(['kept'])
    expect(feed.raw_events.map(({ external_id }) => external_id)).toEqual(['kept'])
    expect(feed.uids.has('cancelled')).toBe(true)
    expect(feed.covered_from).toEqual(new Date('2025-01-10T10:00:00Z'))
  })

  test('an empty calendar has no events, and anything but a calendar throws', () => {
    expect(parse()).toEqual({
      covered_from: undefined,
      events: [],
      is_complete: true,
      raw_events: [],
      uids: new Map(),
      unreadable: new Set(),
    })
    expect(() => parseCalendarFeed('<html>Sign in</html>', NOW)).toThrow(
      'The URL did not return a calendar (no VCALENDAR found)',
    )
  })
})

describe('parseCalendarFeed, series', () => {
  const daily = (extra = '') => `
UID:daily
DTSTART:20250301T100000Z
DTEND:20250301T103000Z
RRULE:FREQ=DAILY;COUNT=3
SUMMARY:Walk${extra}`

  test('a cancelled override drops its occurrence', () => {
    const feed = parse(
      daily(),
      'UID:daily\nRECURRENCE-ID:20250302T100000Z\nDTSTART:20250302T100000Z\nSUMMARY:Walk\nSTATUS:CANCELLED',
    )
    expect(ids(feed)).toEqual(['daily/2025-03-01T10:00:00.000Z', 'daily/2025-03-03T10:00:00.000Z'])
    expect(feed.raw_events.map(({ external_id }) => external_id)).toEqual(['daily'])
  })

  test('a cancelled override listed before a series without STATUS cancels only its occurrence', () => {
    const feed = parse(
      'UID:daily\nRECURRENCE-ID:20250302T100000Z\nDTSTART:20250302T100000Z\nSUMMARY:Walk\nSTATUS:CANCELLED',
      daily(),
    )
    expect(ids(feed)).toEqual(['daily/2025-03-01T10:00:00.000Z', 'daily/2025-03-03T10:00:00.000Z'])
  })

  test.each([
    ['GMT+0200', '07:00'],
    ['GMT+0530', '03:30'],
    ['"(UTC-03:30) Somewhere"', '12:30'],
  ])('a series in %s, an offset without a zone name, is expanded', (tzid, utc) => {
    const feed = parse(
      `UID:offset\nDTSTART;TZID=${tzid}:20250310T090000\nRRULE:FREQ=WEEKLY;COUNT=3\nEXDATE;TZID=${tzid}:20250317T090000\nSUMMARY:Call`,
    )
    expect(ids(feed)).toEqual([`offset/2025-03-10T${utc}:00.000Z`, `offset/2025-03-24T${utc}:00.000Z`])
  })

  test('an override with a rule and a later revision of its own does not replace the series listed after it', () => {
    const feed = parse(
      `UID:daily\nSEQUENCE:1\nRECURRENCE-ID:20250302T100000Z\nDTSTART:20250302T120000Z\nDTEND:20250302T123000Z
RRULE:FREQ=DAILY;COUNT=3\nSUMMARY:Later`,
      daily('\nSEQUENCE:0'),
    )
    expect(times(feed)).toEqual([
      'daily/2025-03-01T10:00:00.000Z 2025-03-01T10:00:00.000Z 2025-03-01T10:30:00.000Z Walk',
      'daily/2025-03-02T10:00:00.000Z 2025-03-02T12:00:00.000Z 2025-03-02T12:30:00.000Z Later',
      'daily/2025-03-03T10:00:00.000Z 2025-03-03T10:00:00.000Z 2025-03-03T10:30:00.000Z Walk',
    ])
  })

  test('an override listed first is moved in a feed with CRLF lines, and in one that is cut off', () => {
    const feed = calendarOf(
      'UID:daily\nRECURRENCE-ID:20250302T100000Z\nDTSTART:20250302T100000Z\nSUMMARY:Walk\nSTATUS:CANCELLED',
      daily(),
    )
    const kept = ['daily/2025-03-01T10:00:00.000Z', 'daily/2025-03-03T10:00:00.000Z']
    expect(ids(parseCalendarFeed(feed.replaceAll('\n', '\r\n'), NOW))).toEqual(kept)
    expect(ids(parseCalendarFeed(feed.replace('\nEND:VCALENDAR', ''), NOW))).toEqual(kept)
  })

  test.each(['BEGIN:VCALENDAR', 'BEGIN:VEVENT'])('thousands of unterminated %s lines parse fast', (line) => {
    const started = performance.now()
    parseCalendarFeed(`BEGIN:VCALENDAR\n${`${line}\n`.repeat(20_000)}`, NOW)
    expect(performance.now() - started).toBeLessThan(1000)
  })

  test('a cancelled series is empty, overrides included, but in the feed', () => {
    const feed = parse(
      daily('\nSTATUS:CANCELLED'),
      'UID:daily\nRECURRENCE-ID:20250302T100000Z\nDTSTART:20250302T120000Z\nSUMMARY:Later',
    )
    expect(feed.events).toEqual([])
    expect(feed.raw_events).toEqual([])
    expect(feed.uids.get('daily')).toEqual({ complete_from: undefined, recurring: true })
    expect(feed.covered_from).toBeUndefined()
  })

  test('an override without a title takes the one of its series', () => {
    const feed = parse(
      daily(),
      'UID:daily\nRECURRENCE-ID:20250302T100000Z\nDTSTART:20250302T120000Z\nDTEND:20250302T123000Z',
    )
    expect(times(feed)).toContain(
      'daily/2025-03-02T10:00:00.000Z 2025-03-02T12:00:00.000Z 2025-03-02T12:30:00.000Z Walk',
    )
  })

  test('an override outside what the rule gives is stored once', () => {
    const feed = parse(
      daily(),
      'UID:daily\nRECURRENCE-ID:20250320T100000Z\nDTSTART:20250321T100000Z\nSUMMARY:Extra',
    )
    expect(ids(feed)).toHaveLength(4)
    expect(times(feed)).toContain(
      'daily/2025-03-20T10:00:00.000Z 2025-03-21T10:00:00.000Z 2025-03-21T10:00:00.000Z Extra',
    )
  })

  test('a feed with only overrides of a series stores those, minus a cancelled one', () => {
    const feed = parse(
      'UID:guest\nRECURRENCE-ID:20250302T100000Z\nDTSTART:20250302T100000Z\nSUMMARY:Off\nSTATUS:CANCELLED',
      'UID:guest\nRECURRENCE-ID:20250309T100000Z\nDTSTART:20250309T100000Z\nDTEND:20250309T110000Z\nSUMMARY:First',
      'UID:guest\nRECURRENCE-ID:20250316T100000Z\nDTSTART:20250316T120000Z\nDTEND:20250316T130000Z\nSUMMARY:Second',
    )
    expect(times(feed)).toEqual([
      'guest/2025-03-09T10:00:00.000Z 2025-03-09T10:00:00.000Z 2025-03-09T11:00:00.000Z First',
      'guest/2025-03-16T10:00:00.000Z 2025-03-16T12:00:00.000Z 2025-03-16T13:00:00.000Z Second',
    ])
    expect(feed.raw_events.map(({ external_id }) => external_id)).toEqual(ids(feed))
    expect(feed.uids.get('guest')?.recurring).toBe(true)
  })

  test('RDATE adds occurrences: UTC, local in a zone, periods, and dates that do not parse are skipped', () => {
    const feed = parse(`
UID:rdates
DTSTART;TZID=Europe/Stockholm:20250115T100000
DTEND;TZID=Europe/Stockholm:20250115T110000
RDATE:20250117T100000Z,20250119T100000Z,nonsense,20251399T100000Z
RDATE;TZID=America/New_York:20250120T100000
RDATE;TZID=Nowhere/Special:20250721T100000
RDATE;VALUE=PERIOD:20250122T100000Z/PT3H
SUMMARY:Now and then`)
    expect(times(feed).toSorted()).toEqual([
      'rdates/2025-01-15T09:00:00.000Z 2025-01-15T09:00:00.000Z 2025-01-15T10:00:00.000Z Now and then',
      'rdates/2025-01-17T10:00:00.000Z 2025-01-17T10:00:00.000Z 2025-01-17T11:00:00.000Z Now and then',
      'rdates/2025-01-19T10:00:00.000Z 2025-01-19T10:00:00.000Z 2025-01-19T11:00:00.000Z Now and then',
      'rdates/2025-01-20T15:00:00.000Z 2025-01-20T15:00:00.000Z 2025-01-20T16:00:00.000Z Now and then',
      'rdates/2025-01-22T10:00:00.000Z 2025-01-22T10:00:00.000Z 2025-01-22T11:00:00.000Z Now and then',
      'rdates/2025-07-21T08:00:00.000Z 2025-07-21T08:00:00.000Z 2025-07-21T09:00:00.000Z Now and then',
    ])
  })

  test('RDATE with all-day dates, one of them also given by the rule', () => {
    const feed = parse(`
UID:days
DTSTART;VALUE=DATE:20250120
RRULE:FREQ=WEEKLY;COUNT=2
RDATE;VALUE=DATE:20250127,20250130
SUMMARY:Day off`)
    expect(times(feed)).toEqual([
      'days/2025-01-20 2025-01-20T00:00:00.000Z 2025-01-21T00:00:00.000Z Day off',
      'days/2025-01-27 2025-01-27T00:00:00.000Z 2025-01-28T00:00:00.000Z Day off',
      'days/2025-01-30 2025-01-30T00:00:00.000Z 2025-01-31T00:00:00.000Z Day off',
    ])
  })

  test('an all-day series honours a date-only EXDATE and a moved day', () => {
    const feed = parse(
      `
UID:cleaning
DTSTART;VALUE=DATE:20250320
DTEND;VALUE=DATE:20250322
RRULE:FREQ=WEEKLY;COUNT=4
EXDATE;VALUE=DATE:20250327
SUMMARY:Cleaning`,
      'UID:cleaning\nRECURRENCE-ID;VALUE=DATE:20250403\nDTSTART;VALUE=DATE:20250405\nDTEND;VALUE=DATE:20250406\nSUMMARY:Moved',
    )
    expect(times(feed)).toEqual([
      'cleaning/2025-03-20 2025-03-20T00:00:00.000Z 2025-03-22T00:00:00.000Z Cleaning',
      'cleaning/2025-04-03 2025-04-05T00:00:00.000Z 2025-04-06T00:00:00.000Z Moved',
      'cleaning/2025-04-10 2025-04-10T00:00:00.000Z 2025-04-12T00:00:00.000Z Cleaning',
    ])
  })

  test('an all-day series honours exceptions given as midnight in a zone, as Exchange writes them', () => {
    const series = `
UID:oof
DTSTART;VALUE=DATE:20250325
RRULE:FREQ=DAILY;COUNT=5
EXDATE;TZID=W. Europe Standard Time:20250327T000000
SUMMARY:Away`
    const moved = `
UID:oof
RECURRENCE-ID;TZID=W. Europe Standard Time:20250328T000000
DTSTART;VALUE=DATE:20250402
SUMMARY:Moved`
    const beyond = `
UID:oof
RECURRENCE-ID;TZID=W. Europe Standard Time:20250410T000000
DTSTART;VALUE=DATE:20250411
SUMMARY:Extra`
    const feed = parse(series, moved, beyond)
    expect(times(feed)).toEqual([
      'oof/2025-03-25 2025-03-25T00:00:00.000Z 2025-03-26T00:00:00.000Z Away',
      'oof/2025-03-26 2025-03-26T00:00:00.000Z 2025-03-27T00:00:00.000Z Away',
      'oof/2025-03-28 2025-04-02T00:00:00.000Z 2025-04-03T00:00:00.000Z Moved',
      'oof/2025-03-29 2025-03-29T00:00:00.000Z 2025-03-30T00:00:00.000Z Away',
      'oof/2025-04-10 2025-04-11T00:00:00.000Z 2025-04-12T00:00:00.000Z Extra',
    ])
    expect(feed.raw_events.map(({ external_id }) => external_id)).toEqual([
      'oof',
      'oof/2025-03-28',
      'oof/2025-04-10',
    ])
  })

  test('of two occurrences on a day, an EXDATE and an override take only their own', () => {
    const feed = parse(
      `
UID:pills
DTSTART:20250301T080000Z
DTEND:20250301T081000Z
RRULE:FREQ=DAILY;COUNT=4;BYHOUR=8,20
EXDATE:20250301T080000Z
SUMMARY:Pills`,
      'UID:pills\nRECURRENCE-ID:20250302T200000Z\nDTSTART:20250302T210000Z\nDTEND:20250302T211000Z\nSUMMARY:Late',
    )
    expect(times(feed)).toEqual([
      'pills/2025-03-01T20:00:00.000Z 2025-03-01T20:00:00.000Z 2025-03-01T20:10:00.000Z Pills',
      'pills/2025-03-02T08:00:00.000Z 2025-03-02T08:00:00.000Z 2025-03-02T08:10:00.000Z Pills',
      'pills/2025-03-02T20:00:00.000Z 2025-03-02T21:00:00.000Z 2025-03-02T21:10:00.000Z Late',
    ])
  })

  test('a date-only EXDATE and RECURRENCE-ID apply to a timed series', () => {
    const feed = parse(
      daily('\nEXDATE;VALUE=DATE:20250301'),
      'UID:daily\nRECURRENCE-ID;VALUE=DATE:20250302\nDTSTART:20250302T150000Z\nSUMMARY:Later',
    )
    expect(times(feed)).toEqual([
      'daily/2025-03-02T10:00:00.000Z 2025-03-02T15:00:00.000Z 2025-03-02T15:00:00.000Z Later',
      'daily/2025-03-03T10:00:00.000Z 2025-03-03T10:00:00.000Z 2025-03-03T10:30:00.000Z Walk',
    ])
  })

  describe('date-only exceptions name the day in the zone of the event', () => {
    const evening = (extra: string) => `
UID:evening
DTSTART;TZID=America/Los_Angeles:20250110T200000
DTEND;TZID=America/Los_Angeles:20250110T210000
SUMMARY:Evening
${extra}`
    const moved =
      'UID:evening\nRECURRENCE-ID;VALUE=DATE:20250111\nDTSTART:20250115T000000Z\nDTEND:20250115T010000Z\nSUMMARY:Moved'
    const jan10 = 'evening/2025-01-11T04:00:00.000Z'
    const jan11 = 'evening/2025-01-12T04:00:00.000Z'
    const jan12 = 'evening/2025-01-13T04:00:00.000Z'

    test.each([
      ['a rule', 'RRULE:FREQ=DAILY;COUNT=3'],
      ['RDATEs in the zone', 'RDATE;TZID=America/Los_Angeles:20250111T200000,20250112T200000'],
      ['RDATEs in UTC', 'RDATE:20250112T040000Z,20250113T040000Z'],
    ])('with %s', (_name, recurrence) => {
      const excluded = parse(evening(`${recurrence}\nEXDATE;VALUE=DATE:20250111`))
      expect(ids(excluded).toSorted()).toEqual([jan10, jan12])

      const overridden = parse(evening(recurrence), moved)
      expect(times(overridden).toSorted()).toEqual([
        `${jan10} 2025-01-11T04:00:00.000Z 2025-01-11T05:00:00.000Z Evening`,
        `${jan11} 2025-01-15T00:00:00.000Z 2025-01-15T01:00:00.000Z Moved`,
        `${jan12} 2025-01-13T04:00:00.000Z 2025-01-13T05:00:00.000Z Evening`,
      ])
    })

    test('with the first occurrence of a series without a rule', () => {
      const feed = parse(evening('RDATE:20250112T040000Z\nEXDATE;VALUE=DATE:20250110'))
      expect(ids(feed)).toEqual([jan11])
    })

    test('with an override outside what the rule gives', () => {
      const feed = parse(
        evening('RRULE:FREQ=DAILY;COUNT=1\nEXDATE;VALUE=DATE:20250120'),
        'UID:evening\nRECURRENCE-ID;TZID=America/Los_Angeles:20250120T200000\nDTSTART:20250122T040000Z\nSUMMARY:Extra',
      )
      expect(ids(feed)).toEqual([jan10])
    })
  })

  test('an open-ended rule ends a year ahead', () => {
    const feed = parse('UID:open\nDTSTART:20250501T100000Z\nRRULE:FREQ=DAILY\nSUMMARY:Walk')
    expect(ids(feed).at(-1)).toBe('open/2026-06-01T10:00:00.000Z')
    expect(feed.uids.get('open')?.complete_from).toBeUndefined()
  })

  test('a series with too many occurrences keeps the latest 5000', () => {
    const feed = parse('UID:long\nDTSTART:20000101T100000Z\nRRULE:FREQ=DAILY\nSUMMARY:Walk')
    expect(feed.events).toHaveLength(5000)
    expect(ids(feed).at(-1)).toBe('long/2026-06-01T10:00:00.000Z')
    expect(feed.uids.get('long')?.complete_from).toEqual(feed.events[0].start)
  })

  test('a rule too long to search from its start is searched from a year back', () => {
    const feed = parse('UID:bi\nDTSTART:19000101T000000Z\nRRULE:FREQ=HOURLY;INTERVAL=12\nSUMMARY:Pill')
    expect(ids(feed)[0]).toBe('bi/2024-05-31T00:00:00.000Z')
    expect(feed.uids.get('bi')?.complete_from).toEqual(new Date('2024-05-31T00:00:00Z'))
  })

  test('a rule that never stops recurring is skipped, and leaves what is stored alone', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const feed = parse('UID:tick\nDTSTART:20200101T000000Z\nRRULE:FREQ=SECONDLY\nSUMMARY:Tick')
    expect(feed.events).toEqual([])
    expect(feed.uids.get('tick')?.complete_from).toEqual(new Date('2026-06-02T00:00:00Z'))
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('tick')
    warn.mockRestore()
  })
})

describe('parseCalendarFeed, limits', () => {
  const hourly = (uid: string) => `UID:${uid}\nDTSTART:20250101T000000Z\nRRULE:FREQ=HOURLY\nSUMMARY:Tick`
  const everySecond = `UID:dense\nDTSTART:20250101T000000Z\nSUMMARY:Dense
RRULE:FREQ=DAILY;BYHOUR=${[...Array(24).keys()]};BYMINUTE=${[...Array(60).keys()]};BYSECOND=${[...Array(60).keys()]}`

  test('a rule that lists every second of the day skips only its own series', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const feed = parse(everySecond, 'UID:kept\nDTSTART:20250116T100000Z\nSUMMARY:Kept')
    expect(ids(feed)).toEqual(['kept'])
    expect(feed.uids.get('dense')).toEqual({
      complete_from: new Date('2026-06-02T00:00:00Z'),
      recurring: true,
    })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('dense')
    warn.mockRestore()
  })

  test('a feed of more than 50,000 events throws', () => {
    const series = Array.from({ length: 12 }, (_, i) => hourly(`h${i}`))
    expect(parse(...series.slice(0, 10)).events).toHaveLength(50_000)
    expect(() => parse(...series)).toThrow('The calendar expands to more than 50,000 events')
  })

  test.each([
    ['titles', `UID:t\nDTSTART:20250101T000000Z\nRRULE:FREQ=HOURLY\nSUMMARY:${'x'.repeat(6000)}`],
    ['ids', hourly('u'.repeat(6000))],
  ])('a series whose %s add up to too much text throws', (_name, series) => {
    expect(() => parse(series)).toThrow('The titles and ids of the expanded calendar are too long')
  })

  test('more than 50,000 RDATE values throw before they are expanded', () => {
    const rdates = Array(50_001).fill('20250117T100000Z').join(',')
    expect(() => parse(`UID:r\nDTSTART:20250101T000000Z\nRDATE:${rdates}\nSUMMARY:R`)).toThrow(
      'The calendar expands to more than 50,000 events',
    )
  })

  describe('time', () => {
    const parseAt = (readings: number[], ...vevents: string[]) => {
      let reading = 0
      return parseCalendarFeed(
        calendarOf(...vevents),
        NOW,
        () => readings[Math.min(reading++, readings.length - 1)],
      )
    }
    const tooLong = 'The calendar takes too long to expand'

    test('is checked before each series', () => {
      expect(parseAt([0, 0, 10_000, 10_000], hourly('a'), hourly('b')).events).toHaveLength(10_000)
      expect(() => parseAt([0, 0, 10_000, 10_001], hourly('a'), hourly('b'))).toThrow(tooLong)
    })

    test('is checked before a rule is searched again', () => {
      const old = 'UID:old\nDTSTART:19000101T000000Z\nRRULE:FREQ=HOURLY;INTERVAL=12\nSUMMARY:Pill'
      expect(parseAt([0, 0, 10_000, 10_000], old).events.length).toBeGreaterThan(0)
      expect(() => parseAt([0, 0, 10_000, 10_001], old)).toThrow(tooLong)
    })

    test('is checked between the parts a large feed is read in', () => {
      const oneOffs = Array.from({ length: 201 }, (_, i) => `UID:${i}\nDTSTART:20250116T100000Z\nSUMMARY:E`)
      expect(parseAt([0, 10_000, 10_000], ...oneOffs).events).toHaveLength(201)
      expect(() => parseAt([0, 10_000, 10_001], ...oneOffs)).toThrow(tooLong)
    })
  })
})

describe('parseCalendarFeed, events that cannot be read', () => {
  const kept = 'UID:kept\nDTSTART:20250116T100000Z\nSUMMARY:Kept'

  test.each([
    ['a rule of an unknown frequency', 'DTSTART:20250101T100000Z\nRRULE:FREQ=FOO'],
    ['a rule that never advances', 'DTSTART:20250101T100000Z\nRRULE:FREQ=DAILY;INTERVAL=0'],
    ['a rule with an unknown weekday', 'DTSTART:20250101T100000Z\nRRULE:FREQ=WEEKLY;BYDAY=XX'],
    ['two starts', 'DTSTART:20250101T100000Z\nDTSTART:20250102T100000Z'],
  ])('one with %s is skipped, the rest of the calendar is read', (_name, lines) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const feed = parse(kept, `UID:odd\\, but known\n${lines}\nSUMMARY:Odd`, kept.replaceAll(/kept/gi, 'also'))
    expect(ids(feed)).toEqual(['kept', 'also'])
    expect(feed.unreadable).toEqual(new Set(['odd, but known']))
    expect(feed.uids.has('odd, but known')).toBe(false)
    expect(warn).toHaveBeenLastCalledWith(
      'Skipped 1 calendar event(s) that cannot be read, the first of them odd, but known',
    )
    warn.mockRestore()
  })

  test('only the latest revision of an event has to have a rule that can be read', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const broken = 'UID:e\nSEQUENCE:1\nDTSTART:20250101T100000Z\nRRULE:FREQ=FOO\nSUMMARY:Broken'
    const oneOff = 'UID:e\nSEQUENCE:2\nDTSTART:20250116T100000Z\nSUMMARY:One-off'
    expect(ids(parse(broken, oneOff))).toEqual(['e'])
    expect(parse(broken, oneOff).unreadable).toEqual(new Set())
    expect(parse(broken, oneOff.replace('SEQUENCE:2', 'SEQUENCE:0')).unreadable).toEqual(new Set(['e']))
    warn.mockRestore()
  })

  test('an alarm that does not end does not take its event along', () => {
    expect(ids(parse(`${kept}\nBEGIN:VALARM\nTRIGGER:-PT15M`))).toEqual(['kept'])
  })

  test('the properties of an alarm are not those of its event', () => {
    const feed = parse(`BEGIN:VALARM\nUID:alarm\nSUMMARY:Alarm\nEND:VALARM\n${kept}`)
    expect(times(feed)).toEqual(['kept 2025-01-16T10:00:00.000Z 2025-01-16T10:00:00.000Z Kept'])
  })
})

describe('parseCalendarFeed, names a feed can choose', () => {
  const plain = 'UID:plain\nDTSTART:20250116T100000Z\nSUMMARY:Plain'

  test.each(['__proto__', 'constructor', 'toString', '"__proto__"'])(
    'an event with uid %s is an event',
    (uid) => {
      const feed = parse(`UID:${uid}\nDTSTART:20250115T100000Z\nSUMMARY:Named\nX-marked:yes`, plain)
      expect(ids(feed)).toEqual([uid.replaceAll('"', ''), 'plain'])
      expect(Object.keys(Object.prototype)).toEqual([])
      expect(Object.keys(Object)).toEqual([])
    },
  )

  test.each(['valueOf:x\nX-DTSTART:x', 'constructor:x', '__proto__:x', '__defineGetter__:x', 'X-uid:other'])(
    'a property %j is ignored, also by later feeds',
    (line) => {
      expect(ids(parse(`${line}\n${plain}`))).toEqual(['plain'])
      expect(ids(parse(plain))).toEqual(['plain'])
    },
  )

  test('property names may be in lower case', () => {
    expect(ids(parse(plain.replaceAll(/^\w+/gm, (name) => name.toLowerCase())))).toEqual(['plain'])
  })
})

describe('parseCalendarFeed, several calendars in one feed', () => {
  const zone = (tzid: string) => `BEGIN:VTIMEZONE\nTZID:${tzid}\nEND:VTIMEZONE`
  const calendar = (...parts: string[]) => ['BEGIN:VCALENDAR', ...parts, 'END:VCALENDAR'].join('\n')
  const at10 = (uid: string) => vevent(`UID:${uid}\nDTSTART:20250115T100000\nSUMMARY:At ten`)

  test('reads them all, each in its own time zone', () => {
    const feed = parseCalendarFeed(
      [
        calendar(zone('Europe/Stockholm'), at10('stockholm')),
        calendar(at10('new-york'), zone('America/New_York')),
        calendar(zone('Europe/Stockholm'), at10('also-stockholm')),
      ].join('\n'),
      NOW,
    )
    expect(
      Object.fromEntries(feed.events.map(({ external_id, start }) => [external_id, start.toISOString()])),
    ).toEqual({
      'also-stockholm': '2025-01-15T09:00:00.000Z',
      'new-york': '2025-01-15T15:00:00.000Z',
      stockholm: '2025-01-15T09:00:00.000Z',
    })
  })

  test('an override in another calendar than its series applies', () => {
    const series = vevent('UID:s\nDTSTART:20250301T100000Z\nRRULE:FREQ=DAILY;COUNT=2\nSUMMARY:Walk')
    const override = vevent('UID:s\nRECURRENCE-ID:20250302T100000Z\nDTSTART:20250302T120000Z\nSUMMARY:Later')
    const feed = parseCalendarFeed(`${calendar(override)}\n${calendar(series)}`, NOW)
    expect(feed.events.map(({ start, summary }) => `${start.toISOString()} ${summary}`)).toEqual([
      '2025-03-01T10:00:00.000Z Walk',
      '2025-03-02T12:00:00.000Z Later',
    ])
  })

  test('tens of thousands of events without a time zone are read fast', () => {
    const started = performance.now()
    const feed = parse(
      ...Array.from({ length: 20_000 }, (_, i) => `UID:${i}\nDTSTART:20250115T100000\nSUMMARY:E`),
    )
    expect(feed.events).toHaveLength(20_000)
    expect(performance.now() - started).toBeLessThan(5000)
  })
})

describe('removedExternalIds', () => {
  const at = (iso: string) => new Date(`${iso}T10:00:00Z`)
  const feedOf = (
    present: string[],
    uids: [string, Partial<FeedUid>][],
    covered_from?: Date,
    unreadable: string[] = [],
  ): CalendarFeed => ({
    covered_from,
    events: present.map((external_id) => ({
      end: undefined,
      external_id,
      start: at('2025-03-01'),
      summary: 'x',
    })),
    is_complete: true,
    raw_events: [],
    unreadable: new Set(unreadable),
    uids: new Map(uids.map(([uid, info]) => [uid, { complete_from: undefined, recurring: true, ...info }])),
  })
  const stored = (external_id: string, day = '2025-03-01', endDay?: string) => ({
    end_time: endDay === undefined ? null : at(endDay),
    external_id,
    start_time: at(day),
  })

  test('keeps what the feed has; drops a cancelled one-off and the old single row of a series', () => {
    const feed = feedOf(
      ['kept', 'series/2025-03-01T10:00:00.000Z'],
      [
        ['kept', { recurring: false }],
        ['cancelled', { recurring: false }],
        ['series', {}],
      ],
    )
    expect(
      removedExternalIds(
        ['kept', 'cancelled', 'series', 'series/2025-03-01T10:00:00.000Z'].map((id) => stored(id)),
        feed,
      ),
    ).toEqual(['cancelled', 'series'])
  })

  test('drops occurrences the series no longer has, also when its uid contains a slash', () => {
    const feed = feedOf([], [['a/b/c', {}]])
    expect(
      removedExternalIds([stored('a/b/c/2025-03-01T10:00:00.000Z'), stored('a/b/c/2025-03-02')], feed),
    ).toEqual(['a/b/c/2025-03-01T10:00:00.000Z', 'a/b/c/2025-03-02'])
  })

  test('leaves occurrences alone from before the point a cut series is complete from', () => {
    const feed = feedOf([], [['s', { complete_from: new Date('2025-03-02T00:00:00Z') }]])
    expect(
      removedExternalIds(
        ['s/2025-03-01', 's/2025-03-01T23:00:00.000Z', 's/2025-03-02', 's/2025-03-03T10:00:00.000Z'].map(
          (id) => stored(id),
        ),
        feed,
      ),
    ).toEqual(['s/2025-03-02', 's/2025-03-03T10:00:00.000Z'])
  })

  test('drops an event the feed does not mention only when it reaches into what the feed covers', () => {
    const feed = feedOf([], [['other', {}]], at('2025-03-10'))
    expect(
      removedExternalIds(
        [
          stored('old', '2025-03-09'),
          stored('gone', '2025-03-10'),
          stored('old-days', '2025-03-05', '2025-03-08'),
          stored('gone-days', '2025-03-05', '2025-03-11'),
          stored('gone-series/2025-03-08', '2025-03-08'),
          stored('gone-series/2025-03-15', '2025-03-15'),
          stored('https://example.com/not-a-key', '2025-03-15'),
        ],
        feed,
      ),
    ).toEqual(['gone', 'gone-days', 'gone-series/2025-03-15', 'https://example.com/not-a-key'])
  })

  test('a whole calendar drops every event it does not mention, but none when it has no events at all', () => {
    const old = [stored('old', '2024-01-01'), stored('old-series/2024-01-08', '2024-01-08'), stored('kept')]
    const cut = stored('s/2025-03-01')
    const feed = feedOf(
      ['kept'],
      [
        ['kept', { recurring: false }],
        ['s', { complete_from: new Date('2025-03-02T00:00:00Z') }],
      ],
      at('2025-03-10'),
    )
    expect(removedExternalIds([...old, cut], feed)).toEqual([])
    expect(removedExternalIds([...old, cut], feed, true)).toEqual(['old', 'old-series/2024-01-08'])
    expect(removedExternalIds([...old, cut], feedOf([], []), true)).toEqual([])
  })

  test('a long event that still reaches into the window does not make older events count as gone', () => {
    const feed = parse(
      'UID:leave\nDTSTART;VALUE=DATE:20250101\nDTEND;VALUE=DATE:20250601\nSUMMARY:Leave',
      'UID:recent\nDTSTART:20250505T100000Z\nDTEND:20250505T110000Z\nSUMMARY:Recent',
    )
    expect(feed.covered_from).toEqual(new Date('2025-05-05T11:00:00Z'))
    expect(
      removedExternalIds(
        [stored('aged-out', '2025-03-01', '2025-03-01'), stored('gone', '2025-05-10', '2025-05-10')],
        feed,
      ),
    ).toEqual(['gone'])
  })

  test('a feed of series alone removes nothing it does not mention', () => {
    const feed = parse('UID:daily\nDTSTART:20250301T100000Z\nRRULE:FREQ=DAILY;COUNT=3\nSUMMARY:Standup')
    expect(feed.covered_from).toBeUndefined()
    expect(
      removedExternalIds(
        [stored('one-off', '2025-03-02'), stored('other-series/2025-03-02T10:00:00.000Z', '2025-03-02')],
        feed,
      ),
    ).toEqual([])
  })

  test('an empty feed removes nothing', () => {
    expect(removedExternalIds([stored('a'), stored('b/2025-03-01')], parse())).toEqual([])
  })

  test('syncing the same feed again removes nothing', () => {
    const feed = parseCalendarFeed(nextcloudIcs, NOW)
    const rows = feed.events.map(({ external_id, start, end }) => ({
      end_time: end ?? null,
      external_id,
      start_time: start,
    }))
    expect(removedExternalIds(rows, feed)).toEqual([])
  })

  test('a feed that is cut short removes nothing, though its complete events are read', () => {
    const whole = calendarOf(
      'UID:first\nDTSTART:20250301T100000Z\nSUMMARY:First',
      'UID:second\nDTSTART:20250302T100000Z\nSUMMARY:Second',
    )
    const cut = parseCalendarFeed(whole.slice(0, whole.indexOf('SUMMARY:Second')), NOW)
    const rows = [stored('first'), stored('second', '2025-03-02'), stored('gone', '2025-03-03')]
    expect(ids(cut)).toEqual(['first'])
    expect(removedExternalIds(rows, cut)).toEqual([])
    expect(removedExternalIds(rows, cut, true)).toEqual([])
    expect(removedExternalIds(rows, parseCalendarFeed(whole, NOW), true)).toEqual(['gone'])
  })

  test('leaves the events alone that the feed has but that could not be read', () => {
    const feed = feedOf(['other'], [['other', {}]], at('2025-01-01'), ['odd'])
    const storedEvents = [stored('odd'), stored('odd/2025-03-02T10:00:00.000Z'), stored('gone')]
    expect(removedExternalIds(storedEvents, feed)).toEqual(['gone'])
    expect(removedExternalIds(storedEvents, feed, true)).toEqual(['gone'])
  })
})
