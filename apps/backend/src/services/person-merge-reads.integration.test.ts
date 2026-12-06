import type { ArticleDraftBlock } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { insertNote } from '../db/notes.ts'
import { insertPerson, mergePeople, purgePerson, restorePerson } from '../db/people.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { unknownPeopleError } from './activity-people.ts'
import { articleSelectorNames } from './article.ts'
import { getChartData } from './chart-data.ts'
import { continuousSelectorsError } from './correlations/explore.ts'
import { resolveSelector } from './correlations/selectors.ts'
import { addActivity } from './mutations.ts'
import { searchNotesForUser } from './notes.ts'

const CONTAINER_TIMEOUT = 120_000

describe('reads of a person merged into another (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  const people = async (user: string) => ({
    anna: await insertPerson(user, { name: 'Anna' }),
    bo: await insertPerson(user, { name: 'Bo' }),
  })

  test("an article block naming them shows the kept person's name, theirs again after an undo", async () => {
    const user = getTestUser()
    const { anna, bo } = await people(user)
    const blocks: ArticleDraftBlock[] = [
      {
        outcome: { kind: 'metric', metric: 'sleep_score' },
        trigger: { kind: 'people', person_id: bo.id },
        type: 'correlation',
      },
    ]

    await mergePeople(user, bo.id, anna.id)
    expect(await articleSelectorNames(user, blocks)).toEqual({ person_names: { [bo.id]: 'Anna' } })

    await restorePerson(user, bo.id)
    expect(await articleSelectorNames(user, blocks)).toEqual({ person_names: { [bo.id]: 'Bo' } })

    await mergePeople(user, bo.id, anna.id)
    await purgePerson(user, bo.id)
    expect(await articleSelectorNames(user, blocks)).toEqual({})
  })

  test('a people selector naming them is accepted and reads the time with the kept person', async () => {
    const user = getTestUser()
    const { anna, bo } = await people(user)
    await addActivity(user, {
      activity_type: 'walking',
      end_time: new Date('2026-11-01T11:00:00Z'),
      people: [bo.id],
      start_time: new Date('2026-11-01T10:00:00Z'),
    })
    await addActivity(user, {
      activity_type: 'walking',
      end_time: new Date('2026-11-02T10:30:00Z'),
      people: [anna.id],
      start_time: new Date('2026-11-02T10:00:00Z'),
    })
    const selector = { kind: 'people', person_id: bo.id } as const
    const minutes = async () =>
      Object.fromEntries(
        (
          await resolveSelector(
            user,
            selector,
            new Date('2026-11-01T00:00:00Z'),
            new Date('2026-11-03T23:59:59Z'),
          )
        ).daily,
      )

    await mergePeople(user, bo.id, anna.id)
    expect(await continuousSelectorsError(user, [selector])).toBeNull()
    expect(await minutes()).toEqual({ '2026-11-01': 60, '2026-11-02': 30 })

    await restorePerson(user, bo.id)
    expect(await minutes()).toEqual({ '2026-11-01': 60 })

    await mergePeople(user, bo.id, anna.id)
    await purgePerson(user, bo.id)
    expect(await continuousSelectorsError(user, [selector])).toEqual(unknownPeopleError([bo.id]))
  })

  test('the journal search and chart related to them read the entries related to the kept person', async () => {
    const user = getTestUser()
    const { anna, bo } = await people(user)
    await insertNote(user, 'time', null, 'Lunch with Bo', new Date('2024-03-04T10:00:00Z'), undefined, {
      related: [{ entity_id: bo.id, entity_type: 'person' }],
    })
    await insertNote(user, 'time', null, 'Tea with Anna', new Date('2024-03-05T10:00:00Z'), undefined, {
      related: [{ entity_id: anna.id, entity_type: 'person' }],
    })
    const searched = async () => {
      const result = await searchNotesForUser(user, { related_id: bo.id, related_type: 'person', tz: 'UTC' })
      return result.success ? result.data.length : result.error
    }
    const charted = async () =>
      (
        await getChartData(user, {
          aggregation: 'count',
          bucket_size: '1M',
          end: '2024-03-31T23:59:59Z',
          journal_related_id: bo.id,
          journal_related_type: 'person',
          source_type: 'journal',
          start: '2024-03-01T00:00:00Z',
        })
      ).buckets.reduce((sum, b) => sum + ('value' in b ? b.value : 0), 0)

    await mergePeople(user, bo.id, anna.id)
    expect(await searched()).toBe(2)
    expect(await charted()).toBe(2)

    await restorePerson(user, bo.id)
    expect(await searched()).toBe(1)
    expect(await charted()).toBe(1)
  })
})
