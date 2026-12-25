import { describe, expect, test } from 'vitest'

import { ANNA_CARD, APPLE_CARD, crlf, ERIK_CARD } from './addressbook.fixtures.ts'
import { contactOf, parseVCards } from './vcard.ts'

const card = (...lines: string[]) =>
  crlf(['BEGIN:VCARD', 'VERSION:3.0', 'UID:u1', 'FN:Anna', ...lines, 'END:VCARD', ''].join('\n'))

const contact = (text: string) => {
  const [first] = parseVCards(text)
  return first ? contactOf(first) : undefined
}

const datesOf = (...lines: string[]) =>
  contact(card(...lines))?.dates.map(({ date, key, label }) => [key, label, date])

describe('parseVCards', () => {
  test('reads group, name, parameters and value of each property', () => {
    expect(
      parseVCards('BEGIN:VCARD\r\nitem1.x-abdate;type="a:b;c";Value=date:2001-02-03\r\nEND:VCARD'),
    ).toEqual([
      [
        {
          group: 'ITEM1',
          name: 'X-ABDATE',
          params: { TYPE: 'a:b;c', VALUE: 'date' },
          value: '2001-02-03',
        },
      ],
    ])
  })

  test('joins folded lines, and reads several cards', () => {
    const cards = parseVCards(card('X-ANNIVERSARY;VALUE=DATE-AND-OR\n -TIME:2015\n\t0620') + card())
    expect(cards).toHaveLength(2)
    expect(cards[0]?.at(-1)).toMatchObject({ params: { VALUE: 'DATE-AND-OR-TIME' }, value: '20150620' })
  })

  test('ignores what is outside a card, unfinished or no property', () => {
    expect(parseVCards('FN:Stray\nBEGIN:VCARD\nnonsense\nFN:Anna\nEND:VCARD\nBEGIN:VCARD\nFN:Bo')).toEqual([
      [{ group: null, name: 'FN', params: {}, value: 'Anna' }],
    ])
    expect(parseVCards('')).toEqual([])
  })
})

describe('contactOf', () => {
  test('a vCard 4 anniversary that Nextcloud writes twice is one', () => {
    expect(contact(crlf(ANNA_CARD))).toEqual({
      dates: [
        { date: '1990-04-12', key: 'birthday', kind: 'birthday', label: 'Birthday' },
        { date: '2015-06-20', key: 'date:anniversary', kind: 'anniversary', label: 'Anniversary' },
      ],
      name: 'Anna Lind',
      uid: 'uid-anna-1',
    })
  })

  test('different dates with one label are told apart by value', () => {
    expect(contact(crlf(ERIK_CARD))).toEqual({
      dates: [
        { date: '--07-04', key: 'birthday', kind: 'birthday', label: 'Birthday' },
        { date: '2001-09-01', key: 'date:anniversary', kind: 'anniversary', label: 'Anniversary' },
        { date: '2010-06-15', key: 'date:anniversary#2', kind: 'anniversary', label: 'Anniversary' },
        { date: '2019-03-02', key: 'date:first met', kind: 'other', label: 'First met' },
      ],
      name: 'Érik Åström',
      uid: 'uid-erik-2',
    })
  })

  test("Apple's marker for no year, also with a year that is none", () => {
    expect(contact(crlf(APPLE_CARD))?.dates).toMatchObject([{ date: '--02-29' }])
    expect(datesOf('BDAY:0000-05-06')).toEqual([['birthday', 'Birthday', '--05-06']])
  })

  test.each([
    ['BDAY;VALUE=DATE:20000101', '2000-01-01'],
    ['bday:19900412T101500Z', '1990-04-12'],
    ['BDAY:1990-04-12t00:00:00', '1990-04-12'],
    ['BDAY:--04-12', '--04-12'],
    ['BDAY:--0229', '--02-29'],
    ['BDAY:20000229', '2000-02-29'],
  ])('reads %s', (line, date) => {
    expect(datesOf(line)).toEqual([['birthday', 'Birthday', date]])
  })

  test.each([
    'BDAY;VALUE=text:circa 1800',
    'BDAY;VALUE=TEXT:19900412',
    'BDAY:20010229',
    'BDAY:19901341',
    'BDAY:1990',
    'BDAY:1990-04',
    'BDAY:---12',
    'BDAY:',
    'X-ANNIVERSARY:soon',
  ])('skips %s', (line) => {
    expect(datesOf(line)).toEqual([])
  })

  test('a date without a label, and labels folded, unescaped and cut', () => {
    expect(
      datesOf(
        'X-ABDATE:2001-01-01',
        'item1.X-ABDATE:2002-02-02',
        'item2.x-abdate:2003-03-03',
        'item2.x-ablabel:Möte\\, första',
        'item3.X-ABDATE:2004-04-04',
        `item3.X-ABLABEL:${'x'.repeat(130)}`,
        'ANNIVERSARY:20050505',
      ),
    ).toEqual([
      ['date:date', 'Date', '2001-01-01'],
      ['date:date#2', 'Date', '2002-02-02'],
      ['date:mote, forsta', 'Möte, första', '2003-03-03'],
      [`date:${'x'.repeat(120)}`, 'x'.repeat(120), '2004-04-04'],
      ['date:anniversary', 'Anniversary', '2005-05-05'],
    ])
  })

  test('keys stay apart when a label looks like the key of a second date', () => {
    const keys = datesOf(
      'i1.X-ABDATE:2001-01-01',
      'i1.X-ABLABEL:Met',
      'i2.X-ABDATE:2002-01-01',
      'i2.X-ABLABEL:Met',
      'i3.X-ABDATE:2003-01-01',
      'i3.X-ABLABEL:Met#2',
    )?.map(([key]) => key)
    expect(new Set(keys).size).toBe(keys?.length)
  })

  test('is named by FN, else N, else the UID', () => {
    const named = (...lines: string[]) =>
      contact(['BEGIN:VCARD', 'UID:u1', ...lines, 'END:VCARD'].join('\n'))?.name
    expect(named('fn: Anna\\, the first ', 'N:Lind;Anna;;;')).toBe('Anna, the first')
    expect(named('FN:', 'N:Lind;Anna;;;')).toBe('Anna Lind')
    expect(named('N:;Anna;;;')).toBe('Anna')
    expect(named('N:Lind')).toBe('Lind')
    expect(named('N:;;;;')).toBe('u1')
    expect(named(`FN:${'x'.repeat(130)}`)).toBe('x'.repeat(120))
  })

  test('is nothing without a UID', () => {
    expect(contact('BEGIN:VCARD\nFN:Anna\nEND:VCARD')).toBeNull()
  })
})
