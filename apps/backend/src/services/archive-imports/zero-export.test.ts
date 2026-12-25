import { describe, expect, test } from 'vitest'

import { parseZeroFirestore } from './zero-export.ts'

const goal = (hours: number) => ({
  accentColorHex: '#000000',
  adjustedGoalHours: null,
  goalId: 'goal-1',
  hours,
  name: 'Made up',
  preset: true,
  usesSunset: false,
})

const fast = (fields: Record<string, unknown>) => ({
  endTimeZone: 'Europe/Stockholm',
  goal: goal(16),
  isEnded: true,
  location: null,
  mood: null,
  notes: 'not stored',
  startTimeZone: 'Europe/Stockholm',
  ...fields,
})

const FIRESTORE = [
  fast({
    end: '2024-03-06T10:31:00Z',
    endWithSeconds: '2024-03-06T10:30:42Z',
    id: '00000000-0000-4000-8000-000000000001',
    start: '2024-03-05T18:30:00Z',
  }),
  fast({
    end: '2021-06-18T08:00:00Z',
    goal: goal(13),
    id: '00000000-0000-4000-8000-000000000002',
    start: '2021-06-17T19:00:00Z',
    startTimeZone: undefined,
  }),
  fast({
    end: null,
    endWithSeconds: null,
    id: '00000000-0000-4000-8000-000000000003',
    isEnded: false,
    start: '2024-12-01T18:00:00Z',
  }),
  { end: '2024-03-06T12:00:00Z', id: 'meal-1', isEnded: true, start: '2024-03-06T11:30:00Z' },
  { fastId: '00000000-0000-4000-8000-000000000001', id: 'mood-1', mood: 3 },
  { notificationsEnabled: true, units: 'metric' },
  'not an object',
  fast({
    end: '2024-04-01T10:00:00Z',
    endWithSeconds: '2024-04-01T09:59:59Z',
    id: '00000000-0000-4000-8000-000000000004',
    start: '2024-04-01T10:00:00Z',
  }),
  fast({
    end: '2024-05-02T06:00:00Z',
    endWithSeconds: '2024-05-02T06:00:17Z',
    id: '00000000-0000-4000-8000-000000000005',
    start: '2024-05-01T18:15:30.999Z',
  }),
  fast({
    end: '2024-06-03T08:00:00Z',
    endWithSeconds: '2024-06-03T08:00:05Z',
    goal: goal(36),
    id: '00000000-0000-4000-8000-000000000006',
    start: '2024-06-01T20:00:00Z',
  }),
  fast({ end: 'yesterday', id: '00000000-0000-4000-8000-000000000007', start: '2024-07-01T20:00:00Z' }),
  fast({
    end: '2024-03-06T10:31:00Z',
    endWithSeconds: '2024-03-06T10:30:42Z',
    id: '00000000-0000-4000-8000-000000000001',
    start: '2024-03-05T18:00:00Z',
  }),
  fast({
    end: '2024-08-02T08:00:00Z',
    goal: { hours: 'sixteen' },
    id: '00000000-0000-4000-8000-000000000008',
    start: '2024-08-01T20:00:00Z',
  }),
]

describe('parseZeroFirestore', () => {
  test('reads the ended fasts with their exact times and goal, each id once', () => {
    expect(parseZeroFirestore(JSON.stringify(FIRESTORE))).toEqual({
      fasts: [
        {
          end: new Date('2024-03-06T10:30:42Z'),
          goal_hours: 16,
          id: '00000000-0000-4000-8000-000000000001',
          start: new Date('2024-03-05T18:30:00Z'),
        },
        {
          end: new Date('2021-06-18T08:00:00Z'),
          goal_hours: 13,
          id: '00000000-0000-4000-8000-000000000002',
          start: new Date('2021-06-17T19:00:00Z'),
        },
        {
          end: new Date('2024-05-02T06:00:17Z'),
          goal_hours: 16,
          id: '00000000-0000-4000-8000-000000000005',
          start: new Date('2024-05-01T18:15:30.999Z'),
        },
        {
          end: new Date('2024-06-03T08:00:05Z'),
          goal_hours: 36,
          id: '00000000-0000-4000-8000-000000000006',
          start: new Date('2024-06-01T20:00:00Z'),
        },
        {
          end: new Date('2024-08-02T08:00:00Z'),
          id: '00000000-0000-4000-8000-000000000008',
          start: new Date('2024-08-01T20:00:00Z'),
        },
      ],
      ongoing: 1,
      unreadable: 2,
    })
  })

  test('reads the same from collections of { id, data } documents', () => {
    const documents = FIRESTORE.filter((record) => typeof record === 'object').map((data, i) => ({
      data,
      id: `document-${i}`,
    }))
    const text = JSON.stringify({
      challengeParticipations: [{ data: { goal: 7, id: 'challenge-1', isActive: false }, id: 'challenge-1' }],
      fasts: [...documents, { data: { pickedPhases: null }, id: 'empty' }],
    })
    expect(parseZeroFirestore(text)).toEqual(parseZeroFirestore(JSON.stringify(FIRESTORE)))
  })

  test('takes the id of a record without one from its document, or the key it is under', () => {
    const record = fast({ end: '2024-03-06T10:00:00Z', start: '2024-03-05T18:00:00Z' })
    const ids = (value: unknown) => parseZeroFirestore(JSON.stringify(value)).fasts.map((found) => found.id)
    expect(ids({ fasts: [{ data: record, id: 'document-1' }] })).toEqual(['document-1'])
    expect(ids({ users: { fasts: { 'key-1': record } } })).toEqual(['key-1'])
    expect(parseZeroFirestore(JSON.stringify([record]))).toMatchObject({ fasts: [], unreadable: 1 })
  })

  describe('fasts under one key', () => {
    const at = (day: number, fields: Record<string, unknown> = {}) =>
      fast({ end: `2024-03-0${day + 1}T10:00:00Z`, start: `2024-03-0${day}T18:00:00Z`, ...fields })
    const parse = (value: unknown) => parseZeroFirestore(JSON.stringify(value))
    const ids = (value: unknown) => parse(value).fasts.map((found) => found.id)

    const idAt = (day: number) => `data@${Date.UTC(2024, 2, day, 18)}`

    test('are all kept when they start at different times, each with its start in its id', () => {
      expect(ids([{ data: at(1) }, { data: at(2) }, { data: at(3) }])).toEqual([idAt(1), idAt(2), idAt(3)])
    })

    test('get the same ids whatever order the file lists them in', () => {
      expect(ids([{ data: at(3) }, { data: at(1) }, { data: at(2) }])).toEqual([idAt(3), idAt(1), idAt(2)])
    })

    test('collapse to one when they start at the same time', () => {
      expect(ids([{ data: at(1) }, { data: at(1) }])).toEqual(['data'])
      expect(ids([{ data: at(1) }, { data: at(2) }, { data: at(2) }])).toEqual([idAt(1), idAt(2)])
    })

    test('leave a fast with an id of its own alone', () => {
      expect(ids([{ data: at(1, { id: 'a' }) }, { data: at(2) }, { data: at(3) }])).toEqual([
        'a',
        idAt(2),
        idAt(3),
      ])
    })

    test('collapse to one when they carry the same id of their own', () => {
      expect(parse([{ data: at(1, { id: 'a' }) }, { data: at(2, { id: 'a' }) }]).fasts).toEqual([
        {
          end: new Date('2024-03-02T10:00:00Z'),
          goal_hours: 16,
          id: 'a',
          start: new Date('2024-03-01T18:00:00Z'),
        },
      ])
    })
  })

  test.each([
    ['epoch seconds', 1709661600, 1709719200],
    ['epoch milliseconds', 1709661600000, 1709719200000],
    ['Firestore timestamps', { _nanoseconds: 0, _seconds: 1709661600 }, { nanos: 0, seconds: 1709719200 }],
  ])('reads %s, and names in snake_case', (_name, start, end) => {
    const record = { end_with_seconds: end, goal: goal(16), id: 'a', is_ended: true, start }
    expect(parseZeroFirestore(JSON.stringify([record])).fasts).toEqual([
      {
        end: new Date('2024-03-06T10:00:00Z'),
        goal_hours: 16,
        id: 'a',
        start: new Date('2024-03-05T18:00:00Z'),
      },
    ])
  })

  const nested = (depth: number, text: string) => `${'['.repeat(depth)}${text}${']'.repeat(depth)}`
  const read = (text: string) => parseZeroFirestore(text).fasts.map((found) => found.id)
  const times = { end: '2024-03-06T10:00:00Z', start: '2024-03-05T18:00:00Z' }

  test('reads a fast 32 levels down, none deeper, and survives any nesting', () => {
    const record = JSON.stringify(fast({ ...times, id: 'a' }))
    expect(read(nested(32, record))).toEqual(['a'])
    expect(parseZeroFirestore(nested(33, record))).toEqual({ fasts: [], ongoing: 0, unreadable: 0 })
    expect(read(nested(100_000, record))).toEqual([])
  })

  test('survives a time nested in itself', () => {
    const start = `${'{"seconds":'.repeat(100_000)}1${'}'.repeat(100_000)}`
    const text = `[{"id":"a","isEnded":true,"startTimeZone":"UTC","end":"2024-03-06T10:00:00Z","start":${start}}]`
    expect(parseZeroFirestore(text)).toEqual({ fasts: [], ongoing: 0, unreadable: 1 })
  })

  test('takes an id of at most 200 characters', () => {
    const longest = 'a'.repeat(200)
    const long = 'a'.repeat(201)
    expect(read(JSON.stringify([fast({ ...times, id: longest })]))).toEqual([longest])
    expect(read(JSON.stringify([{ data: fast({ ...times, id: long }), id: 'document-1' }]))).toEqual([
      'document-1',
    ])
    const none = { fasts: [], ongoing: 0, unreadable: 1 }
    expect(parseZeroFirestore(JSON.stringify([fast({ ...times, id: long })]))).toEqual(none)
    expect(parseZeroFirestore(JSON.stringify({ [long]: fast(times) }))).toEqual(none)
  })

  test.each([
    ['starts as 2000 does', '2000-01-01T00:00:00Z', '2000-01-01T16:00:00Z', 1],
    ['starts before 2000', '1999-12-31T23:59:59Z', '2000-01-01T16:00:00Z', 0],
    ['lasts 400 days', '2023-01-01T00:00:00Z', '2024-02-05T00:00:00Z', 1],
    ['lasts longer than 400 days', '2023-01-01T00:00:00Z', '2024-02-05T00:00:01Z', 0],
  ])('a fast that %s', (_name, start, end, readable) => {
    const parsed = parseZeroFirestore(JSON.stringify([fast({ end, id: 'a', start })]))
    expect(parsed.fasts).toHaveLength(readable)
    expect(parsed.unreadable).toBe(1 - readable)
  })

  test('finds no fasts in other records', () => {
    const none = { fasts: [], ongoing: 0, unreadable: 0 }
    expect(parseZeroFirestore('{"fasts": []}')).toEqual(none)
    expect(parseZeroFirestore('[{"weight": 80}]')).toEqual(none)
    expect(parseZeroFirestore('null')).toEqual(none)
  })

  test('throws on text that is not JSON', () => {
    expect(() => parseZeroFirestore('not json')).toThrow()
  })
})
