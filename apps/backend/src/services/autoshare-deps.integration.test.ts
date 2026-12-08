import type { DataSource } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import type { AutoshareCandidate, AutoshareRuleRecord } from '../db/index.ts'

import { insertActivity } from '../db/activities/index.ts'
import { insertNote } from '../db/notes.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { createAutoshareDeps, getAutoshareGroup } from './autoshare-deps.ts'
import { notifier } from './notifications.ts'

const CONTAINER_TIMEOUT = 120_000

const T0 = new Date('2026-08-01T08:00:00Z')
const MINUTE = 60_000

const rule = (over: Partial<AutoshareRuleRecord> = {}): AutoshareRuleRecord => ({
  activity_types: ['yoga'],
  created_at: T0,
  data_filters: [],
  delay_minutes: 10,
  enabled: true,
  enabled_at: T0,
  id: '9d0124e7-d161-4855-a54f-fa8bdb45c4f2',
  include_chart: false,
  include_exercise_trends: false,
  include_exercises: false,
  include_map: false,
  included_metrics: [],
  max_age_hours: 24,
  max_duration_seconds: null,
  message: null,
  min_distance_meters: null,
  min_duration_seconds: null,
  name: 'Yoga',
  series_metrics: [],
  source: null,
  tags: [],
  updated_at: T0,
  visibility: 'followers',
  ...over,
})

const insertYoga = (
  user: string,
  startMinutes: number,
  endMinutes: number,
  source: DataSource,
): Promise<string> =>
  insertActivity(user, {
    activity_type: 'yoga',
    end_time: new Date(T0.getTime() + endMinutes * MINUTE),
    source,
    start_time: new Date(T0.getTime() + startMinutes * MINUTE),
  })

describe('auto-share post creation', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  const deps = createAutoshareDeps(() => {}, notifier)

  test('the post carries the group’s description as it is at posting time, before the rule’s message', async () => {
    const user = getTestUser()
    const anchor = await insertYoga(user, 0, 30, 'garmin')
    const member = await insertYoga(user, 1, 30, 'aurboda')
    await insertNote(user, 'activity', member, 'Breaks to check the #bread')
    const group = await getAutoshareGroup(user, {
      created_at: T0,
      end_time: T0,
      id: anchor,
    } as AutoshareCandidate)

    const post = await deps.createPost(
      user,
      group[0]!,
      rule({ message: '#aurboda' }),
      group.map((m) => m.id),
    )

    expect(post).toMatchObject({ message: 'Breaks to check the #bread\n\n#aurboda' })
    expect(post!.tags).toEqual(expect.arrayContaining(['bread', 'aurboda']))
  })

  test('a group without a description keeps the rule’s message alone', async () => {
    const user = getTestUser()
    const anchor = await insertYoga(user, 0, 30, 'garmin')
    const group = await getAutoshareGroup(user, {
      created_at: T0,
      end_time: T0,
      id: anchor,
    } as AutoshareCandidate)

    const post = await deps.createPost(user, group[0]!, rule(), [anchor])

    expect(post).toMatchObject({ message: null })
  })
})
