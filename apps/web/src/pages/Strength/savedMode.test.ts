import { AxiosError } from 'axios'
import { describe, expect, it, vi } from 'vitest'

import type { Activity } from '../../state/api/types'
import type { SessionDraft } from './sessionModel'

vi.mock('../../config', () => ({ API_URL: 'http://api.test' }))

import { type ActivityQuery, isOver, savedMode } from './savedMode'

const sets = (count: number) =>
  Array.from({ length: count }, () => ({ exercise: 'Squat', reps: 5, weight: 100 }))
const activity = (data: object, row: object = {}) =>
  ({
    activity_type: 'strength_training',
    data: { sets: sets(3), ...data },
    id: 's1',
    source: 'aurboda',
    start_time: new Date('2026-12-29T17:00:00Z'),
    ...row,
  }) as unknown as Activity
const draft = (id: string | undefined, saved: boolean): SessionDraft => ({
  blocks: [{ exercise: 'Squat', id: 'b1', planned: [], sets: sets(8) }],
  id,
  rev: 8,
  saved_rev: saved ? 8 : 7,
  start_time: '2026-12-29T17:00:00.000Z',
})

const goesOn = activity({ in_progress: true })
const ended = activity({})
const discarded = activity({ in_progress: true }, { deleted_at: '2026-12-29T18:00:00Z' })
const has = (data: Activity, kept: boolean): ActivityQuery => ({
  data: { activity: data },
  error: null,
  isLoading: false,
  kept,
})
const setCount = (mode: ReturnType<typeof savedMode>) =>
  'draft' in mode ? mode.draft.blocks.flatMap((block) => block.sets).length : undefined

describe('what a session opens as', () => {
  it.each<[string, Activity, boolean, SessionDraft | undefined, string, number?]>([
    ['goes on, answered', goesOn, false, undefined, 'live', 3],
    ['goes on, answered, saved draft', goesOn, false, draft('s1', true), 'live', 3],
    ['goes on, answered, unsaved draft', goesOn, false, draft('s1', false), 'live', 8],
    ['goes on, answered, saved draft of another', goesOn, false, draft('s2', true), 'live', 3],
    ['goes on, answered, unsaved draft of another', goesOn, false, draft('s2', false), 'other-draft', 8],
    ['goes on, kept copy', goesOn, true, undefined, 'error'],
    ['goes on, kept copy, saved draft', goesOn, true, draft('s1', true), 'live', 8],
    ['goes on, kept copy, unsaved draft', goesOn, true, draft('s1', false), 'live', 8],
    ['goes on, kept copy, saved draft of another', goesOn, true, draft('s2', true), 'error'],
    ['goes on, kept copy, unsaved draft of another', goesOn, true, draft('s2', false), 'other-draft', 8],
    [
      'goes on, kept copy, unsaved draft without an id',
      goesOn,
      true,
      draft(undefined, false),
      'other-draft',
      8,
    ],
    ['ended, answered', ended, false, undefined, 'edit'],
    ['ended, answered, unsaved draft', ended, false, draft('s1', false), 'edit'],
    ['ended, kept copy', ended, true, undefined, 'edit'],
    ['ended, kept copy, saved draft', ended, true, draft('s1', true), 'edit'],
    ['ended, kept copy, unsaved draft', ended, true, draft('s1', false), 'edit'],
    ['discarded, kept copy, saved draft', discarded, true, draft('s1', true), 'gone'],
    ['discarded, kept copy, unsaved draft', discarded, true, draft('s1', false), 'live', 8],
  ])('%s', (_case, data, kept, local, kind, count) => {
    const mode = savedMode('s1', has(data, kept), local)
    expect(mode.kind).toBe(kind)
    expect(setCount(mode)).toBe(count)
  })

  it('says that a connection is needed only where a copy is what there is', () => {
    expect(savedMode('s1', has(goesOn, true), undefined)).toEqual({ kind: 'error', needsConnection: true })
    const failed = { data: undefined, error: new AxiosError('', 'ERR_NETWORK'), isLoading: false }
    expect(savedMode('s1', failed, undefined)).toEqual({ kind: 'error' })
  })
})

describe('whether a draft may give way to a new session', () => {
  it.each([
    ['goes on in the kept copy', goesOn, draft('s1', true), false],
    ['ended in the kept copy', ended, draft('s1', true), true],
    ['ended in the kept copy, unsaved here', ended, draft('s1', false), false],
  ])('%s', (_case, data, local, expected) => {
    expect(isOver(local, has(data, true))).toBe(expected)
  })
})
