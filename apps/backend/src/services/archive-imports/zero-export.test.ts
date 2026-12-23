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
