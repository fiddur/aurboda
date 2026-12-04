import { describe, expect, test } from 'vitest'

import {
  type ActivityPeopleDeps,
  activityPeopleError,
  activityRowIds,
  livePersonIdForRead,
  peopleOfActivities,
  personReadError,
  refusalBody,
  resolvePersonIdsForRead,
  unknownPeopleError,
} from './activity-people.ts'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const MERGED = '33333333-3333-4333-8333-333333333333'
const ROW1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ROW2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const deps = (
  linked: Record<string, { id: string; name: string }[]> = {},
): ActivityPeopleDeps & { asked: string[][]; resolved: string[][] } => {
  const asked: string[][] = []
  const resolved: string[][] = []
  const liveAs: Record<string, string> = { [A]: A, [MERGED]: A }
  return {
    asked,
    listLiveIds: async (_user, ids) => ids.filter((id) => id === A),
    peopleFor: async (_user, ids) => {
      asked.push(ids)
      return new Map(Object.entries(linked).filter(([id]) => ids.includes(id)))
    },
    resolveLiveIds: async (_user, ids) => {
      resolved.push(ids)
      return ids.flatMap((id) => (liveAs[id] ? [{ id, live_id: liveAs[id] }] : []))
    },
    resolved,
  }
}

describe('activityPeopleError', () => {
  test('is null for no people and names every id that is not a live person', async () => {
    expect(await activityPeopleError('u', undefined, deps())).toBeNull()
    expect(await activityPeopleError('u', [], deps())).toBeNull()
    expect(await activityPeopleError('u', [A], deps())).toBeNull()
    expect(await activityPeopleError('u', [A, B, 'x'], deps())).toEqual({
      error: `Unknown people: ${B}, x`,
      error_code: 'unknown_people',
      success: false,
      unknown_ids: [B, 'x'],
    })
  })

  test('refuses a person merged into another, as any deleted person', async () => {
    expect(await activityPeopleError('u', [MERGED], deps())).toEqual(unknownPeopleError([MERGED]))
  })
})

describe('refusalBody', () => {
  test("keeps an unknown person's code and ids, and sends any other refusal as its text", () => {
    expect(refusalBody(unknownPeopleError([A]))).toEqual(unknownPeopleError([A]))
    expect(refusalBody({ error: 'Activity not found' })).toEqual({
      error: 'Activity not found',
      success: false,
    })
  })
})

describe('resolvePersonIdsForRead', () => {
  test('reads a live id as itself and a merged-away one as the person it was merged into, in one lookup', async () => {
    const d = deps()
    const upper = MERGED.toUpperCase()
    expect(await resolvePersonIdsForRead('u', [A, upper, B, 'x', A], d)).toEqual({
      resolved: new Map([
        [A, A],
        [upper, A],
      ]),
      unknown: [B, 'x'],
    })
    expect(d.resolved).toEqual([[A, MERGED, B]])
  })

  test('makes no lookup without a well-formed id', async () => {
    const d = deps()
    expect(await resolvePersonIdsForRead('u', ['x'], d)).toEqual({ resolved: new Map(), unknown: ['x'] })
    expect(await resolvePersonIdsForRead('u', [], d)).toEqual({ resolved: new Map(), unknown: [] })
    expect(d.resolved).toEqual([])
  })
})

describe('personReadError', () => {
  test('is null for no people and for people read as live, and names the rest', async () => {
    expect(await personReadError('u', undefined, deps())).toBeNull()
    expect(await personReadError('u', [], deps())).toBeNull()
    expect(await personReadError('u', [A, MERGED], deps())).toBeNull()
    expect(await personReadError('u', [MERGED, B, 'x'], deps())).toEqual(unknownPeopleError([B, 'x']))
  })
})

describe('livePersonIdForRead', () => {
  test('is the live person an id reads as, else the id itself', async () => {
    expect(await livePersonIdForRead('u', MERGED, deps())).toBe(A)
    expect(await livePersonIdForRead('u', A, deps())).toBe(A)
    expect(await livePersonIdForRead('u', B, deps())).toBe(B)
  })
})

describe('peopleOfActivities', () => {
  test('unions the people over each item’s rows, sorted by name, in one lookup', async () => {
    const d = deps({
      [ROW1]: [{ id: B, name: 'Bo' }],
      [ROW2]: [
        { id: A, name: 'Anna' },
        { id: B, name: 'Bo' },
      ],
    })
    const result = await peopleOfActivities(
      'u',
      [{ id: `merged:${ROW1}`, source_ids: [ROW2] }, { id: ROW1 }, { id: 'nope' }],
      activityRowIds,
      d,
    )
    expect(result).toEqual([
      [
        { id: A, name: 'Anna' },
        { id: B, name: 'Bo' },
      ],
      [{ id: B, name: 'Bo' }],
      undefined,
    ])
    expect(d.asked).toEqual([[ROW1, ROW2]])
  })

  test('makes no lookup without row ids', async () => {
    const d = deps()
    expect(await peopleOfActivities('u', [{}], activityRowIds, d)).toEqual([undefined])
    expect(d.asked).toEqual([])
  })
})
