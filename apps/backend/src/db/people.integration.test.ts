import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { insertMergedActivity, insertOverride } from './activities/mutations.ts'
import { query } from './connection.ts'
import { getNoteById, insertNote } from './notes.ts'
import {
  addActivityPeople,
  countPersonActivityGroups,
  countPersonActivityGroupsByType,
  deletePersonDate,
  getLivePersonByActor,
  getPeopleForActivities,
  getPeopleForActivityGroups,
  getPeopleNamesVersion,
  getPerson,
  getPersonDate,
  insertPerson,
  insertPersonDate,
  listActivityGroupMembers,
  listActivityGroupRowIds,
  listActivityIntervalsWithPeople,
  listActorPresentations,
  listDeletedPeople,
  listImportantDateSources,
  listLinkedActivityIds,
  listLivePersonIds,
  listPeople,
  listPeopleNamed,
  listPeopleWithActivities,
  listPersonActivityGroups,
  listPersonDates,
  mergePeople,
  pruneDeletedPeople,
  purgePerson,
  resolveLivePersonIds,
  restorePerson,
  setActivityGroupPeople,
  setActivityPeople,
  softDeletePerson,
  updatePerson,
  updatePersonActorCache,
  updatePersonDate,
} from './people.ts'
import { listTimelineEntriesByActor, upsertTimelineEntry } from './timeline.ts'

const CONTAINER_TIMEOUT = 120_000
const MISSING = '99999999-9999-4999-8999-999999999999'
const ACTOR = 'https://example.social/users/anna'

const insertActivity = async (
  user: string,
  start: string,
  deleted = false,
  options: { source?: string; type?: string } = {},
): Promise<string> => {
  const result = await query<{ id: string }>(
    user,
    `INSERT INTO activities (source, activity_type, start_time, end_time, deleted_at)
     VALUES ($4, $5, $1, $2, $3) RETURNING id`,
    [
      start,
      new Date(new Date(start).getTime() + 3_600_000),
      deleted ? new Date() : null,
      options.source ?? 'aurboda',
      options.type ?? 'walking',
    ],
  )
  return result.rows[0]!.id
}

/**
 * An override of `target` that `target` is superseded by, and a third live row superseded by
 * `target`: one activity whose rows are linked more than one step apart.
 */
const linkedChain = async (user: string): Promise<{ override: string; target: string; third: string }> => {
  const target = await insertActivity(user, '2026-11-01T10:00:00Z', false, { source: 'garmin' })
  const third = await insertActivity(user, '2026-11-01T10:00:00Z', false, { source: 'strava' })
  const override = (await insertOverride(user, [target], {
    activity_type: 'walking',
    end_time: new Date('2026-11-01T11:00:00Z'),
    start_time: new Date('2026-11-01T10:00:00Z'),
  }))!.id!
  await query(user, 'UPDATE activities SET superseded_by = $1 WHERE id = $2', [override, target])
  await query(user, 'UPDATE activities SET superseded_by = $1 WHERE id = $2', [target, third])
  return { override, target, third }
}

describe('People Integration Tests', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('insertPerson, getPerson, updatePerson and listPeople', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, {
      birth_day: 12,
      birth_month: 4,
      birth_year: null,
      birthday_notify_days_before: 3,
      name: 'Anna',
      relationship: 'friend',
    })
    expect(anna).toMatchObject({
      actor_uri: null,
      archived: false,
      birth_day: 12,
      birth_month: 4,
      birth_year: null,
      birthday_notify_days_before: 3,
      deleted_at: null,
      name: 'Anna',
      relationship: 'friend',
    })
    const bo = await insertPerson(user, { archived: true, name: 'bo' })
    expect((await listPeople(user)).map((p) => p.name)).toEqual(['Anna'])
    expect((await listPeople(user, { include_archived: true })).map((p) => p.name)).toEqual(['Anna', 'bo'])

    const updated = await updatePerson(user, anna.id, { birth_day: null, birth_month: null, name: 'Anna B' })
    expect(updated).toMatchObject({
      birth_day: null,
      birth_month: null,
      name: 'Anna B',
      relationship: 'friend',
    })
    expect(updated!.updated_at.getTime()).toBeGreaterThanOrEqual(anna.updated_at.getTime())
    expect(await updatePerson(user, MISSING, { name: 'x' })).toBeNull()
    expect((await getPerson(user, bo.id))?.name).toBe('bo')
  })

  test('the actor and its cache, and at most one live profile per actor', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, {
      actor_cache: { actor_handle: '@anna@example.social', actor_icon: null, actor_name: 'Anna' },
      actor_uri: ACTOR,
      name: 'Anna',
    })
    expect(anna).toMatchObject({ actor_handle: '@anna@example.social', actor_name: 'Anna', actor_uri: ACTOR })
    expect(anna.actor_cached_at).toBeInstanceOf(Date)
    expect((await getLivePersonByActor(user, ACTOR))?.id).toBe(anna.id)
    await expect(insertPerson(user, { actor_uri: ACTOR, name: 'Again' })).rejects.toMatchObject({
      code: '23505',
    })

    await updatePersonActorCache(user, anna.id, ACTOR, {
      actor_handle: '@anna@example.social',
      actor_icon: 'https://example.social/a.png',
      actor_name: 'Anna A.',
    })
    expect(await getPerson(user, anna.id)).toMatchObject({ actor_icon: 'https://example.social/a.png' })

    const cleared = await updatePerson(user, anna.id, { actor_uri: null })
    expect(cleared).toMatchObject({ actor_cached_at: null, actor_handle: null, actor_uri: null })
    expect(await getLivePersonByActor(user, ACTOR)).toBeNull()
  })

  test('soft delete hides a person, restore brings them back, and is refused while the actor is taken', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { actor_uri: ACTOR, name: 'Anna' })
    expect(await softDeletePerson(user, anna.id)).toBe(true)
    expect(await softDeletePerson(user, anna.id)).toBe(false)
    expect(await getPerson(user, anna.id)).toBeNull()
    expect((await getPerson(user, anna.id, { include_deleted: true }))?.deleted_at).toBeInstanceOf(Date)
    expect(await listPeople(user)).toEqual([])
    expect((await listDeletedPeople(user)).map((p) => p.id)).toEqual([anna.id])
    expect(await updatePerson(user, anna.id, { name: 'x' })).toBeNull()

    const annie = await insertPerson(user, { actor_uri: ACTOR, name: 'Annie' })
    expect(await restorePerson(user, anna.id)).toMatchObject({
      holder: { id: annie.id },
      status: 'actor_taken',
    })
    await updatePerson(user, annie.id, { actor_uri: null })
    expect(await restorePerson(user, anna.id)).toMatchObject({
      person: { deleted_at: null },
      status: 'restored',
    })
    expect(await restorePerson(user, anna.id)).toMatchObject({ status: 'live' })
    expect(await restorePerson(user, MISSING)).toEqual({ status: 'not_found' })
  })

  test('getPeopleNamesVersion changes on an add, a rename, a delete and a restore, not on other edits', async () => {
    const user = getTestUser()
    const empty = await getPeopleNamesVersion(user)
    const anna = await insertPerson(user, { name: 'Anna' })
    const added = await getPeopleNamesVersion(user)
    expect(added).not.toBe(empty)
    await updatePerson(user, anna.id, { archived: true, relationship: 'friend' })
    expect(await getPeopleNamesVersion(user)).toBe(added)
    await updatePerson(user, anna.id, { name: 'Annie' })
    const renamed = await getPeopleNamesVersion(user)
    expect(renamed).not.toBe(added)
    await softDeletePerson(user, anna.id)
    const deleted = await getPeopleNamesVersion(user)
    expect(deleted).not.toBe(renamed)
    await restorePerson(user, anna.id)
    expect(await getPeopleNamesVersion(user)).toBe(renamed)
  })

  test('listLivePersonIds names only live people', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    const bo = await insertPerson(user, { name: 'Bo' })
    await softDeletePerson(user, bo.id)
    expect(await listLivePersonIds(user, [anna.id, bo.id, MISSING])).toEqual([anna.id])
    expect(await listLivePersonIds(user, [])).toEqual([])
  })

  test('resolveLivePersonIds reads a merged-away person as the live one it was merged into', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    const bo = await insertPerson(user, { name: 'Bo' })
    const cy = await insertPerson(user, { name: 'Cy' })
    const gone = await insertPerson(user, { name: 'Gone' })
    const purged = await insertPerson(user, { name: 'Purged' })
    const intoDeleted = await insertPerson(user, { name: 'Into deleted' })
    const deletedTarget = await insertPerson(user, { name: 'Deleted target' })
    await softDeletePerson(user, gone.id)
    await mergePeople(user, anna.id, bo.id)
    await mergePeople(user, bo.id, cy.id)
    await mergePeople(user, purged.id, cy.id)
    await purgePerson(user, purged.id)
    await mergePeople(user, intoDeleted.id, deletedTarget.id)
    await softDeletePerson(user, deletedTarget.id)
    const byId = (rows: { id: string; live_id: string }[]) =>
      rows.toSorted((a, b) => a.id.localeCompare(b.id))

    expect(
      byId(
        await resolveLivePersonIds(user, [
          anna.id,
          bo.id,
          cy.id,
          gone.id,
          purged.id,
          intoDeleted.id,
          MISSING,
        ]),
      ),
    ).toEqual(
      byId([
        { id: anna.id, live_id: cy.id },
        { id: bo.id, live_id: cy.id },
        { id: cy.id, live_id: cy.id },
      ]),
    )
    expect(await resolveLivePersonIds(user, [])).toEqual([])

    await restorePerson(user, bo.id)
    expect(byId(await resolveLivePersonIds(user, [anna.id, bo.id]))).toEqual(
      byId([
        { id: anna.id, live_id: bo.id },
        { id: bo.id, live_id: bo.id },
      ]),
    )
  })

  test('dates: insert, list, get, update and delete, scoped to the person', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    const bo = await insertPerson(user, { name: 'Bo' })
    const late = await insertPersonDate(user, anna.id, { day: 1, kind: 'other', label: 'Late', month: 12 })
    const early = await insertPersonDate(user, anna.id, {
      day: 3,
      kind: 'anniversary',
      label: 'Wedding',
      month: 6,
      notify_days_before: 7,
      year: 2015,
    })
    expect(early).toMatchObject({ day: 3, kind: 'anniversary', month: 6, notify_days_before: 7, year: 2015 })
    expect((await listPersonDates(user, anna.id)).map((d) => d.id)).toEqual([early.id, late.id])
    expect(await getPersonDate(user, bo.id, early.id)).toBeNull()
    expect(await updatePersonDate(user, bo.id, early.id, { label: 'x' })).toBeNull()
    expect(
      await updatePersonDate(user, anna.id, early.id, { notify_days_before: null, year: null }),
    ).toMatchObject({
      label: 'Wedding',
      notify_days_before: null,
      year: null,
    })
    expect(await deletePersonDate(user, bo.id, late.id)).toBe(false)
    expect(await deletePersonDate(user, anna.id, late.id)).toBe(true)
    expect((await getPersonDate(user, anna.id, early.id))?.label).toBe('Wedding')
  })

  test('listImportantDateSources: dates and birthdays of live, non-archived people', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { birth_day: 12, birth_month: 4, birth_year: 1990, name: 'Anna' })
    await insertPersonDate(user, anna.id, { day: 1, kind: 'anniversary', label: 'Wedding', month: 6 })
    await insertPerson(user, { name: 'No birthday' })
    await insertPerson(user, { archived: true, birth_day: 1, birth_month: 1, name: 'Archived' })
    const gone = await insertPerson(user, { birth_day: 2, birth_month: 2, name: 'Gone' })
    await softDeletePerson(user, gone.id)

    const sources = await listImportantDateSources(user)
    expect(sources).toHaveLength(2)
    expect(sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          date_id: null,
          kind: 'birthday',
          month: 4,
          person_name: 'Anna',
          year: 1990,
        }),
        expect.objectContaining({ kind: 'anniversary', label: 'Wedding', person_id: anna.id }),
      ]),
    )
  })

  test('activity links: set, add, read live people only, and recent activities', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    const bo = await insertPerson(user, { name: 'bo' })
    const walk = await insertActivity(user, '2026-11-01T10:00:00Z')
    const later = await insertActivity(user, '2026-11-02T10:00:00Z')
    const deletedWalk = await insertActivity(user, '2026-11-03T10:00:00Z', true)

    await setActivityPeople(user, walk, [bo.id, anna.id])
    await addActivityPeople(user, later, [anna.id])
    await addActivityPeople(user, later, [anna.id])
    await addActivityPeople(user, deletedWalk, [anna.id])
    let linked = await getPeopleForActivities(user, [walk, later])
    expect(linked.get(walk)).toEqual([
      { id: anna.id, name: 'Anna' },
      { id: bo.id, name: 'bo' },
    ])
    expect(linked.get(later)).toEqual([{ id: anna.id, name: 'Anna' }])

    await setActivityPeople(user, walk, [bo.id], [later])
    linked = await getPeopleForActivities(user, [walk, later])
    expect(linked.get(walk)).toEqual([{ id: bo.id, name: 'bo' }])
    expect(linked.has(later)).toBe(false)

    await setActivityPeople(user, later, [anna.id])
    expect((await listPersonActivityGroups(user, anna.id, {}, { limit: 20 })).map((a) => a.id)).toEqual([
      later,
    ])
    await softDeletePerson(user, bo.id)
    expect((await getPeopleForActivities(user, [walk])).has(walk)).toBe(false)
    expect(await getPeopleForActivities(user, [])).toEqual(new Map())
  })

  test('the live people with any of the given names, archived ones too', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    const anna2 = await insertPerson(user, { name: 'Anna' })
    const bo = await insertPerson(user, { name: 'Bo' })
    await insertPerson(user, { name: 'Cy' })
    const gone = await insertPerson(user, { name: 'Anna' })
    await softDeletePerson(user, gone.id)
    await updatePerson(user, bo.id, { archived: true })

    const named = await listPeopleNamed(user, ['Anna', 'Bo', 'Nobody'])

    expect(named.toSorted((a, b) => a.created_at.getTime() - b.created_at.getTime())).toEqual([
      { created_at: anna.created_at, id: anna.id, name: 'Anna' },
      { created_at: anna2.created_at, id: anna2.id, name: 'Anna' },
      { created_at: bo.created_at, id: bo.id, name: 'Bo' },
    ])
    expect(await listPeopleNamed(user, [])).toEqual([])
  })

  test("an activity group's people: its own and its live superseded rows', live people once each", async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    const bo = await insertPerson(user, { name: 'Bo' })
    const gone = await insertPerson(user, { name: 'Cy' })
    await softDeletePerson(user, gone.id)
    const winner = await insertActivity(user, '2026-11-01T10:00:00Z')
    const superseded = await insertActivity(user, '2026-11-01T10:00:00Z', false, { source: 'garmin' })
    const deletedSuperseded = await insertActivity(user, '2026-11-01T10:00:00Z', true, { source: 'strava' })
    const alone = await insertActivity(user, '2026-11-02T10:00:00Z')
    await query(user, 'UPDATE activities SET superseded_by = $1 WHERE id = ANY($2::uuid[])', [
      winner,
      [superseded, deletedSuperseded],
    ])
    await addActivityPeople(user, winner, [anna.id])
    await addActivityPeople(user, superseded, [anna.id, bo.id, gone.id])
    await addActivityPeople(user, deletedSuperseded, [gone.id])

    const people = await getPeopleForActivityGroups(user, [winner, alone])

    expect(people.get(winner)?.map((p) => p.name)).toEqual(['Anna', 'Bo'])
    expect(people.get(winner)?.[0]).toEqual({ created_at: anna.created_at, id: anna.id, name: 'Anna' })
    expect(people.has(alone)).toBe(false)
    expect(await getPeopleForActivityGroups(user, [])).toEqual(new Map())
  })

  test('the rows of an activity group are the same from any of its live rows', async () => {
    const user = getTestUser()
    const synced = await insertActivity(user, '2026-11-01T10:00:00Z', false, { source: 'garmin' })
    const override = (await insertOverride(user, [synced], {
      activity_type: 'walking',
      end_time: new Date('2026-11-01T11:00:00Z'),
      start_time: new Date('2026-11-01T10:00:00Z'),
    }))!.id!
    const sibling = await insertActivity(user, '2026-11-01T10:00:00Z', false, { source: 'strava' })
    const deletedSibling = await insertActivity(user, '2026-11-01T10:00:00Z', true, { source: 'oura' })
    const alone = await insertActivity(user, '2026-11-02T10:00:00Z')
    await query(user, 'UPDATE activities SET superseded_by = $1 WHERE id = ANY($2::uuid[])', [
      override,
      [sibling, deletedSibling],
    ])
    const group = [synced, override, sibling].toSorted()

    for (const member of group) expect(await listActivityGroupRowIds(user, member)).toEqual(group)
    expect(await listActivityGroupRowIds(user, alone)).toEqual([alone])
    expect(await listActivityGroupRowIds(user, deletedSibling)).toEqual(group)
    expect(await listActivityGroupRowIds(user, MISSING)).toEqual([])
  })

  test('the group is the closure over its links, the same from every member', async () => {
    const user = getTestUser()
    const { override, target, third } = await linkedChain(user)
    const alone = await insertActivity(user, '2026-11-02T10:00:00Z')
    const group = [override, target, third].toSorted()

    for (const member of group) expect(await listActivityGroupRowIds(user, member)).toEqual(group)
    expect(await listActivityGroupRowIds(user, alone)).toEqual([alone])
  })

  test('a soft-deleted override does not join its former targets', async () => {
    const user = getTestUser()
    const first = await insertActivity(user, '2026-11-01T10:00:00Z', false, { source: 'garmin' })
    const second = await insertActivity(user, '2026-11-01T10:01:00Z', false, { source: 'strava' })
    const override = (await insertOverride(user, [first, second], {
      activity_type: 'walking',
      end_time: new Date('2026-11-01T11:00:00Z'),
      start_time: new Date('2026-11-01T10:00:00Z'),
    }))!.id!
    await query(user, 'UPDATE activities SET deleted_at = NOW() WHERE id = $1', [override])
    await query(user, 'UPDATE activities SET superseded_by = NULL WHERE id = ANY($1::uuid[])', [
      [first, second],
    ])

    expect(await listActivityGroupRowIds(user, first)).toEqual([first])
    expect(await listActivityGroupRowIds(user, second)).toEqual([second])
  })

  test("a group's people are the same from every member, each person once", async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    const bo = await insertPerson(user, { name: 'Bo' })
    const { override, target, third } = await linkedChain(user)
    await addActivityPeople(user, third, [anna.id])
    await addActivityPeople(user, override, [anna.id])
    await addActivityPeople(user, target, [bo.id])

    const people = await getPeopleForActivityGroups(user, [override, target, third])

    for (const member of [override, target, third]) {
      expect(people.get(member)?.map((p) => p.id)).toEqual([anna.id, bo.id])
    }
  })

  test("setting a group's people from any member writes them on one row and clears the others", async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    const bo = await insertPerson(user, { name: 'Bo' })
    const synced = await insertActivity(user, '2026-11-01T10:00:00Z', false, { source: 'garmin' })
    const override = (await insertOverride(user, [synced], {
      activity_type: 'walking',
      end_time: new Date('2026-11-01T11:00:00Z'),
      start_time: new Date('2026-11-01T10:00:00Z'),
    }))!.id!
    const sibling = await insertActivity(user, '2026-11-01T10:00:00Z', false, { source: 'strava' })
    const alone = await insertActivity(user, '2026-11-02T10:00:00Z')
    await query(user, 'UPDATE activities SET superseded_by = $1 WHERE id = $2', [override, sibling])
    await addActivityPeople(user, synced, [anna.id])
    await addActivityPeople(user, sibling, [anna.id])
    await addActivityPeople(user, alone, [anna.id])

    await setActivityGroupPeople(user, sibling, override, [bo.id])

    const linked = await getPeopleForActivities(user, [synced, override, sibling, alone])
    expect(linked.get(override)).toEqual([{ id: bo.id, name: 'Bo' }])
    expect(linked.has(synced)).toBe(false)
    expect(linked.has(sibling)).toBe(false)
    expect(linked.get(alone)).toEqual([{ id: anna.id, name: 'Anna' }])
  })

  describe("a person's activities as merge groups", () => {
    test('pages newest first across equal start times, with every row once', async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { name: 'Anna' })
      const ids: string[] = []
      for (const type of ['walking', 'running', 'yoga']) {
        ids.push(await insertActivity(user, '2026-11-01T10:00:00Z', false, { type }))
      }
      ids.push(await insertActivity(user, '2026-11-02T10:00:00Z'))
      for (const id of ids) await addActivityPeople(user, id, [anna.id])

      const first = await listPersonActivityGroups(user, anna.id, {}, { limit: 2 })
      const second = await listPersonActivityGroups(user, anna.id, {}, { before: first.at(-1)!, limit: 2 })
      const third = await listPersonActivityGroups(user, anna.id, {}, { before: second.at(-1)!, limit: 2 })
      const paged = [...first, ...second, ...third].map((g) => g.id)
      expect(paged[0]).toBe(ids[3])
      expect(paged.toSorted()).toEqual(ids.toSorted())
      expect(third).toHaveLength(0)
      expect(first[0]!.start_us).toBe(String(Date.parse('2026-11-02T10:00:00Z') * 1000))
      expect(await countPersonActivityGroups(user, anna.id, {})).toBe(4)
    })

    test('total and the page follow the type and period filters', async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { name: 'Anna' })
      const walk = await insertActivity(user, '2026-11-01T10:00:00Z')
      const run = await insertActivity(user, '2026-11-02T10:00:00Z', false, { type: 'running' })
      const laterWalk = await insertActivity(user, '2026-11-03T10:00:00Z')
      for (const id of [walk, run, laterWalk]) await addActivityPeople(user, id, [anna.id])

      expect(await countPersonActivityGroups(user, anna.id, { types: ['walking'] })).toBe(2)
      expect(
        await countPersonActivityGroups(user, anna.id, {
          end: new Date('2026-11-02T23:00:00Z'),
          start: new Date('2026-11-01T12:00:00Z'),
        }),
      ).toBe(1)
      expect(
        (await listPersonActivityGroups(user, anna.id, { types: ['walking'] }, { limit: 10 })).map(
          (g) => g.id,
        ),
      ).toEqual([laterWalk, walk])
      expect(await countPersonActivityGroupsByType(user, anna.id)).toEqual([
        { activity_type: 'walking', count: 2 },
        { activity_type: 'running', count: 1 },
      ])
    })

    test('a synced row and its override, both linked, are one group under the override', async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { name: 'Anna' })
      const synced = await insertActivity(user, '2026-11-01T10:00:00Z', false, { source: 'garmin' })
      const override = await insertOverride(user, [synced], {
        activity_type: 'walking',
        end_time: new Date('2026-11-01T11:00:00Z'),
        start_time: new Date('2026-11-01T10:00:00Z'),
        title: 'Stroll',
      })
      await addActivityPeople(user, synced, [anna.id])
      await addActivityPeople(user, override!.id!, [anna.id])

      const groups = await listPersonActivityGroups(user, anna.id, {}, { limit: 10 })
      expect(groups.map((g) => g.id)).toEqual([override!.id])
      expect(await countPersonActivityGroups(user, anna.id, {})).toBe(1)
      const members = await listActivityGroupMembers(user, [override!.id!])
      expect(
        members
          .get(override!.id!)
          ?.map((a) => a.id)
          .toSorted(),
      ).toEqual([synced, override!.id].toSorted())
    })

    test('deleted activities are left out, and only linked live rows are listed by id', async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { name: 'Anna' })
      const live = await insertActivity(user, '2026-11-01T10:00:00Z')
      const gone = await insertActivity(user, '2026-11-02T10:00:00Z', true)
      await addActivityPeople(user, live, [anna.id])
      await addActivityPeople(user, gone, [anna.id])

      expect((await listPersonActivityGroups(user, anna.id, {}, { limit: 10 })).map((g) => g.id)).toEqual([
        live,
      ])
      expect(await countPersonActivityGroups(user, anna.id, {})).toBe(1)
      expect((await listActivityGroupMembers(user, [gone])).get(gone) ?? []).toEqual([])
      expect(await listActivityGroupMembers(user, [])).toEqual(new Map())
      const unlinked = await insertActivity(user, '2026-11-03T10:00:00Z')
      expect((await listLinkedActivityIds(user, anna.id, [live, gone, unlinked])).toSorted()).toEqual([live])
      expect(await listLinkedActivityIds(user, anna.id, [unlinked])).toEqual([])
      expect(await listLinkedActivityIds(user, anna.id, [])).toEqual([])
    })

    test('lists by id every row whose activity group has a linked row, as the person page counts it (#2427)', async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { name: 'Anna' })
      const { override, target, third } = await linkedChain(user)
      await addActivityPeople(user, third, [anna.id])
      const unlinked = await insertActivity(user, '2026-11-03T10:00:00Z')

      expect(
        (await listLinkedActivityIds(user, anna.id, [override, target, third, unlinked])).toSorted(),
      ).toEqual([override, target, third].toSorted())
      expect(await listLinkedActivityIds(user, anna.id, [override])).toEqual([override])
      expect(await countPersonActivityGroups(user, anna.id, {})).toBe(1)
    })

    test('an activity linked on rows more than one step apart counts once, under the override', async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { name: 'Anna' })
      const { override, target, third } = await linkedChain(user)
      await query(user, 'UPDATE activities SET superseded_by = NULL WHERE id = ANY($1::uuid[])', [
        [override, target],
      ])
      await addActivityPeople(user, third, [anna.id])
      await addActivityPeople(user, override, [anna.id])

      expect(await countPersonActivityGroups(user, anna.id, {})).toBe(1)
      expect((await listPersonActivityGroups(user, anna.id, {}, { limit: 10 })).map((g) => g.id)).toEqual([
        override,
      ])
      expect(await countPersonActivityGroupsByType(user, anna.id)).toEqual([
        { activity_type: 'walking', count: 1 },
      ])
      const members = await listActivityGroupMembers(user, [override])
      expect(
        members
          .get(override)
          ?.map((a) => a.id)
          .toSorted(),
      ).toEqual([override, target, third].toSorted())
    })
  })

  test('a merged activity is with everyone its sources were with', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    const bo = await insertPerson(user, { name: 'Bo' })
    const first = await insertActivity(user, '2026-11-01T10:00:00Z')
    const second = await insertActivity(user, '2026-11-01T11:30:00Z')
    await setActivityPeople(user, first, [anna.id])
    await setActivityPeople(user, second, [anna.id, bo.id])
    const merged = await insertMergedActivity(
      user,
      {
        activity_type: 'walking',
        end_time: new Date('2026-11-01T12:30:00Z'),
        source: 'aurboda',
        start_time: new Date('2026-11-01T09:00:00Z'),
      },
      [first, second],
    )
    expect((await getPeopleForActivities(user, [merged])).get(merged)?.map((p) => p.name)).toEqual([
      'Anna',
      'Bo',
    ])
    expect((await getPeopleForActivities(user, [first])).get(first)?.map((p) => p.name)).toEqual(['Anna'])
  })

  test('purgePerson removes the person with dates, links and notes about them', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    await insertPersonDate(user, anna.id, { day: 1, kind: 'other', label: 'x', month: 1 })
    const walk = await insertActivity(user, '2026-11-01T10:00:00Z')
    await setActivityPeople(user, walk, [anna.id])
    const note = await insertNote(user, 'person', anna.id, 'Likes tea')
    const reply = await insertNote(user, 'note', note.id, 'Green')
    const other = await insertNote(user, 'activity', walk, 'Nice walk')

    expect(await purgePerson(user, anna.id)).toBe(true)
    expect(await getPerson(user, anna.id, { include_deleted: true })).toBeNull()
    expect(await listPersonDates(user, anna.id)).toEqual([])
    expect((await getPeopleForActivities(user, [walk])).has(walk)).toBe(false)
    expect(await getNoteById(user, note.id, { include_deleted: true })).toBeNull()
    expect(await getNoteById(user, reply.id, { include_deleted: true })).toBeNull()
    expect(await getNoteById(user, other.id)).not.toBeNull()
    expect(await purgePerson(user, anna.id)).toBe(false)
  })

  test('pruneDeletedPeople removes only the people deleted longer ago than the retention', async () => {
    const user = getTestUser()
    const old = await insertPerson(user, { name: 'Old' })
    const recent = await insertPerson(user, { name: 'Recent' })
    const live = await insertPerson(user, { name: 'Live' })
    const note = await insertNote(user, 'person', old.id, 'gone')
    await query(user, `UPDATE people SET deleted_at = NOW() - interval '31 days' WHERE id = $1`, [old.id])
    await softDeletePerson(user, recent.id)

    expect(await pruneDeletedPeople(user, 30)).toBe(1)
    expect(await getPerson(user, old.id, { include_deleted: true })).toBeNull()
    expect(await getPerson(user, recent.id, { include_deleted: true })).not.toBeNull()
    expect(await getPerson(user, live.id)).not.toBeNull()
    expect(await getNoteById(user, note.id, { include_deleted: true })).toBeNull()
  })

  test('listActorPresentations and listTimelineEntriesByActor read the follow row and the timeline', async () => {
    const user = getTestUser()
    await query(
      user,
      `INSERT INTO feed_following (actor_uri, inbox_uri, handle, display_name, avatar_url, accepted)
       VALUES ($1, $2, '@anna@example.social', 'Anna', NULL, true)`,
      [ACTOR, `${ACTOR}/inbox`],
    )
    for (const [n, published] of [
      [1, '2026-11-01T10:00:00Z'],
      [2, '2026-11-02T10:00:00Z'],
    ] as const) {
      await upsertTimelineEntry(user, {
        actor_uri: ACTOR,
        avatar_url: `https://example.social/${n}.png`,
        content: `<p>post ${n}</p>`,
        display_name: `Anna ${n}`,
        handle: '@anna@example.social',
        object_uri: `${ACTOR}/statuses/${n}`,
        published_at: new Date(published),
      })
    }
    const { following, timeline } = await listActorPresentations(user, [ACTOR])
    expect(following).toEqual([
      {
        accepted: true,
        actor_uri: ACTOR,
        avatar_url: null,
        display_name: 'Anna',
        handle: '@anna@example.social',
      },
    ])
    expect(timeline).toHaveLength(1)
    expect(timeline[0]?.actor_uri).toBe(ACTOR)
    expect(await listActorPresentations(user, [])).toEqual({ following: [], timeline: [] })

    const posts = await listTimelineEntriesByActor(user, ACTOR, 1)
    expect(posts.map((p) => p.object_uri)).toEqual([`${ACTOR}/statuses/2`])
    expect(await listTimelineEntriesByActor(user, 'https://elsewhere/u', 10)).toEqual([])
  })

  test('listActivityIntervalsWithPeople reads the live activities with live people in the range', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    const bo = await insertPerson(user, { name: 'Bo' })
    const withAnna = await insertActivity(user, '2026-03-02T10:00:00Z')
    const withBo = await insertActivity(user, '2026-03-03T10:00:00Z')
    await insertActivity(user, '2026-03-04T10:00:00Z')
    const deleted = await insertActivity(user, '2026-03-05T10:00:00Z', true)
    const outside = await insertActivity(user, '2026-04-01T10:00:00Z')
    await addActivityPeople(user, withAnna, [anna.id])
    await addActivityPeople(user, withBo, [bo.id])
    await addActivityPeople(user, deleted, [anna.id])
    await addActivityPeople(user, outside, [anna.id])
    const from = new Date('2026-03-01T00:00:00Z')
    const to = new Date('2026-03-10T00:00:00Z')

    const starts = (rows: { start_time: Date }[]) => rows.map((r) => r.start_time.toISOString())
    expect(starts(await listActivityIntervalsWithPeople(user, from, to))).toEqual([
      '2026-03-02T10:00:00.000Z',
      '2026-03-03T10:00:00.000Z',
    ])
    expect(starts(await listActivityIntervalsWithPeople(user, from, to, anna.id))).toEqual([
      '2026-03-02T10:00:00.000Z',
    ])

    await softDeletePerson(user, bo.id)
    expect(starts(await listActivityIntervalsWithPeople(user, from, to))).toEqual([
      '2026-03-02T10:00:00.000Z',
    ])
    expect(await listActivityIntervalsWithPeople(user, from, to, bo.id)).toEqual([])
  })

  test('listPeopleWithActivities lists live, non-archived people with a live activity', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'anna' })
    const bo = await insertPerson(user, { name: 'Bo' })
    const archived = await insertPerson(user, { archived: true, name: 'Cy' })
    const gone = await insertPerson(user, { name: 'Di' })
    const onlyDeleted = await insertPerson(user, { name: 'Ed' })
    await insertPerson(user, { name: 'Fi' })
    const live = await insertActivity(user, '2026-03-02T10:00:00Z')
    const deletedActivity = await insertActivity(user, '2026-03-03T10:00:00Z', true)
    await addActivityPeople(user, live, [anna.id, bo.id, archived.id, gone.id])
    await addActivityPeople(user, deletedActivity, [onlyDeleted.id])
    await softDeletePerson(user, gone.id)

    expect(await listPeopleWithActivities(user)).toEqual([
      { id: anna.id, name: 'anna' },
      { id: bo.id, name: 'Bo' },
    ])
  })
  describe('mergePeople and undoing it with restorePerson', () => {
    const insertRule = async (user: string, people: string[]): Promise<string> => {
      const result = await query<{ id: string }>(
        user,
        `INSERT INTO deduction_rules (name, conditions, output_activity_type, output_people)
         VALUES ('r', '[]', 'walking', $1::uuid[]) RETURNING id`,
        [people],
      )
      return result.rows[0]!.id
    }
    const ruleRecord = async (user: string, ruleId: string, activityId: string, personId: string) =>
      query(
        user,
        'INSERT INTO rule_activity_people (rule_id, activity_id, person_id, added) VALUES ($1, $2, $3, true)',
        [ruleId, activityId, personId],
      )
    const outputPeople = async (user: string, ruleId: string): Promise<string[]> =>
      (
        await query<{ output_people: string[] }>(
          user,
          'SELECT output_people FROM deduction_rules WHERE id = $1',
          [ruleId],
        )
      ).rows[0]!.output_people
    const linkedPeople = async (user: string, activityId: string): Promise<string[]> =>
      (
        await query<{ person_id: string }>(
          user,
          'SELECT person_id FROM activity_people WHERE activity_id = $1 ORDER BY person_id',
          [activityId],
        )
      ).rows.map((row) => row.person_id)
    const rulePeople = async (user: string, ruleId: string, activityId: string): Promise<string[]> =>
      (
        await query<{ person_id: string }>(
          user,
          'SELECT person_id FROM rule_activity_people WHERE rule_id = $1 AND activity_id = $2 ORDER BY person_id',
          [ruleId, activityId],
        )
      ).rows.map((row) => row.person_id)
    const refTargets = async (user: string, table: string, noteId: string): Promise<string[]> =>
      (
        await query<{ entity_id: string }>(
          user,
          `SELECT entity_id FROM ${table} WHERE note_id = $1 AND entity_type = 'person' ORDER BY entity_id`,
          [noteId],
        )
      ).rows.map((row) => row.entity_id)
    const addRef = async (user: string, table: string, noteId: string, personId: string) =>
      query(user, `INSERT INTO ${table} (note_id, entity_type, entity_id) VALUES ($1, 'person', $2)`, [
        noteId,
        personId,
      ])
    const sorted = (ids: string[]) => ids.toSorted()

    const fixture = async (user: string) => {
      const anna = await insertPerson(user, { name: 'Anna' })
      const bo = await insertPerson(user, { name: 'Bo' })
      const onlyBo = await insertActivity(user, '2026-11-01T10:00:00Z')
      const both = await insertActivity(user, '2026-11-02T10:00:00Z')
      const deletedWalk = await insertActivity(user, '2026-11-03T10:00:00Z', true)
      await addActivityPeople(user, onlyBo, [bo.id])
      await addActivityPeople(user, both, [anna.id, bo.id])
      await addActivityPeople(user, deletedWalk, [bo.id])
      const ruleBo = await insertRule(user, [bo.id])
      const ruleBoth = await insertRule(user, [anna.id, bo.id])
      await ruleRecord(user, ruleBo, onlyBo, bo.id)
      await ruleRecord(user, ruleBo, both, bo.id)
      await ruleRecord(user, ruleBoth, both, anna.id)
      await ruleRecord(user, ruleBoth, both, bo.id)
      const boDate = await insertPersonDate(user, bo.id, {
        day: 1,
        kind: 'anniversary',
        label: 'Met',
        month: 6,
      })
      const boDuplicate = await insertPersonDate(user, bo.id, {
        day: 9,
        kind: 'other',
        label: 'Party',
        month: 9,
      })
      await insertPersonDate(user, anna.id, { day: 9, kind: 'other', label: 'PARTY', month: 9 })
      const noteAboutBo = await insertNote(user, 'person', bo.id, 'Likes tea')
      const reply = await insertNote(user, 'note', noteAboutBo.id, 'Green')
      const journal = await insertNote(user, 'day', null, 'Lunch with Bo', undefined, undefined, {
        date: '2026-11-02',
      })
      const journalBoth = await insertNote(user, 'day', null, 'Both', undefined, undefined, {
        date: '2026-11-03',
      })
      await addRef(user, 'note_links', journal.id, bo.id)
      await addRef(user, 'note_links', journalBoth.id, bo.id)
      await addRef(user, 'note_links', journalBoth.id, anna.id)
      await addRef(user, 'note_link_dismissals', journal.id, bo.id)
      return {
        anna,
        bo,
        boDate,
        boDuplicate,
        both,
        deletedWalk,
        journal,
        journalBoth,
        noteAboutBo,
        onlyBo,
        reply,
        ruleBo,
        ruleBoth,
      }
    }

    test('moves every relation to the target, leaves what the target has on the source, and logs it', async () => {
      const user = getTestUser()
      const f = await fixture(user)
      const outcome = await mergePeople(user, f.bo.id, f.anna.id)
      expect(outcome.status).toBe('merged')
      if (outcome.status !== 'merged') return
      expect(outcome.source.id).toBe(f.bo.id)
      expect(outcome.target.id).toBe(f.anna.id)
      expect(sorted(outcome.log.activity_ids)).toEqual(sorted([f.onlyBo, f.deletedWalk]))
      expect(outcome.log.rule_activity).toEqual([[f.ruleBo, f.onlyBo]])
      expect(sorted(outcome.log.rules.map((r) => `${r.id}:${r.had_target}`))).toEqual(
        sorted([`${f.ruleBo}:false`, `${f.ruleBoth}:true`]),
      )
      expect(outcome.log.date_ids).toEqual([f.boDate.id])
      expect(outcome.log.note_ids).toEqual([f.noteAboutBo.id])
      expect(outcome.log.link_note_ids).toEqual([f.journal.id])
      expect(outcome.log.dismissal_note_ids).toEqual([f.journal.id])
      expect(outcome.log.filled).toEqual({})

      expect(await linkedPeople(user, f.onlyBo)).toEqual([f.anna.id])
      expect(await linkedPeople(user, f.deletedWalk)).toEqual([f.anna.id])
      expect(sorted(await linkedPeople(user, f.both))).toEqual(sorted([f.anna.id, f.bo.id]))
      expect(await rulePeople(user, f.ruleBo, f.onlyBo)).toEqual([f.anna.id])
      expect(await rulePeople(user, f.ruleBo, f.both)).toEqual([f.bo.id])
      expect(sorted(await rulePeople(user, f.ruleBoth, f.both))).toEqual(sorted([f.anna.id, f.bo.id]))
      expect(await outputPeople(user, f.ruleBo)).toEqual([f.anna.id])
      expect(await outputPeople(user, f.ruleBoth)).toEqual([f.anna.id])
      expect((await listPersonDates(user, f.anna.id)).map((d) => d.label)).toEqual(['Met', 'PARTY'])
      expect((await listPersonDates(user, f.bo.id)).map((d) => d.id)).toEqual([f.boDuplicate.id])
      expect((await getNoteById(user, f.noteAboutBo.id))?.entity_id).toBe(f.anna.id)
      expect((await getNoteById(user, f.reply.id))?.entity_id).toBe(f.noteAboutBo.id)
      expect(await refTargets(user, 'note_links', f.journal.id)).toEqual([f.anna.id])
      expect(sorted(await refTargets(user, 'note_links', f.journalBoth.id))).toEqual(
        sorted([f.anna.id, f.bo.id]),
      )
      expect(await refTargets(user, 'note_link_dismissals', f.journal.id)).toEqual([f.anna.id])

      expect(await getPerson(user, f.bo.id)).toBeNull()
      expect(await getPerson(user, f.bo.id, { include_deleted: true })).toMatchObject({
        merged_into: f.anna.id,
      })
      expect(await listDeletedPeople(user)).toMatchObject([
        { id: f.bo.id, merged_into: f.anna.id, merged_into_name: 'Anna' },
      ])
    })

    test('restoring the source undoes the merge, keeping what the user changed since', async () => {
      const user = getTestUser()
      const f = await fixture(user)
      await mergePeople(user, f.bo.id, f.anna.id)
      const laterDate = await insertPersonDate(user, f.anna.id, {
        day: 2,
        kind: 'other',
        label: 'Later',
        month: 2,
      })
      await setActivityPeople(user, f.deletedWalk, [])

      expect(await restorePerson(user, f.bo.id)).toMatchObject({
        person: { deleted_at: null, merged_into: null },
        status: 'restored',
      })
      expect(await linkedPeople(user, f.onlyBo)).toEqual([f.bo.id])
      expect(await linkedPeople(user, f.deletedWalk)).toEqual([])
      expect(sorted(await linkedPeople(user, f.both))).toEqual(sorted([f.anna.id, f.bo.id]))
      expect(await rulePeople(user, f.ruleBo, f.onlyBo)).toEqual([f.bo.id])
      expect(sorted(await rulePeople(user, f.ruleBoth, f.both))).toEqual(sorted([f.anna.id, f.bo.id]))
      expect(await outputPeople(user, f.ruleBo)).toEqual([f.bo.id])
      expect(sorted(await outputPeople(user, f.ruleBoth))).toEqual(sorted([f.anna.id, f.bo.id]))
      expect(sorted((await listPersonDates(user, f.bo.id)).map((d) => d.id))).toEqual(
        sorted([f.boDate.id, f.boDuplicate.id]),
      )
      expect((await listPersonDates(user, f.anna.id)).map((d) => d.id)).toContain(laterDate.id)
      expect((await getNoteById(user, f.noteAboutBo.id))?.entity_id).toBe(f.bo.id)
      expect(await refTargets(user, 'note_links', f.journal.id)).toEqual([f.bo.id])
      expect(sorted(await refTargets(user, 'note_links', f.journalBoth.id))).toEqual(
        sorted([f.anna.id, f.bo.id]),
      )
      expect(await refTargets(user, 'note_link_dismissals', f.journal.id)).toEqual([f.bo.id])
      expect(
        (await query<{ merge_log: unknown }>(user, 'SELECT merge_log FROM people WHERE id = $1', [f.bo.id]))
          .rows[0]!.merge_log,
      ).toBeNull()
    })

    test('refuses an unknown or deleted person on either side', async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { name: 'Anna' })
      const bo = await insertPerson(user, { name: 'Bo' })
      expect(await mergePeople(user, MISSING, anna.id)).toEqual({ status: 'source_not_found' })
      expect(await mergePeople(user, bo.id, MISSING)).toEqual({ status: 'target_not_found' })
      await softDeletePerson(user, anna.id)
      expect(await mergePeople(user, bo.id, anna.id)).toEqual({ status: 'target_not_found' })
      expect(await mergePeople(user, anna.id, bo.id)).toEqual({ status: 'source_not_found' })
      await expect(mergePeople(user, bo.id, bo.id)).rejects.toThrow()
    })

    test('fills only the empty fields of the target, and the undo clears those still as filled', async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { name: 'Anna', relationship: 'friend' })
      const bo = await insertPerson(user, {
        actor_cache: { actor_handle: '@bo@example.social', actor_icon: null, actor_name: 'Bo B' },
        actor_uri: ACTOR,
        birth_day: 12,
        birth_month: 4,
        birth_year: 1990,
        birthday_notify_days_before: 3,
        name: 'Bo',
        pronouns: 'they/them',
        relationship: 'colleague',
      })
      const outcome = await mergePeople(user, bo.id, anna.id)
      if (outcome.status !== 'merged') throw new Error(outcome.status)
      expect(outcome.log.filled).toEqual({
        actor_uri: ACTOR,
        birth: { day: 12, month: 4, year: 1990 },
        birthday_notify_days_before: 3,
        pronouns: 'they/them',
      })
      expect(outcome.target).toMatchObject({
        actor_handle: '@bo@example.social',
        actor_name: 'Bo B',
        actor_uri: ACTOR,
        birth_day: 12,
        birth_month: 4,
        birth_year: 1990,
        birthday_notify_days_before: 3,
        name: 'Anna',
        pronouns: 'they/them',
        relationship: 'friend',
      })
      expect(outcome.target.updated_at.getTime()).toBeGreaterThan(anna.updated_at.getTime())

      await updatePerson(user, anna.id, { pronouns: 'she/her' })
      expect(await restorePerson(user, bo.id)).toMatchObject({
        person: { actor_uri: ACTOR, deleted_at: null },
        status: 'restored',
      })
      expect(await getPerson(user, anna.id)).toMatchObject({
        actor_handle: null,
        actor_uri: null,
        birth_day: null,
        birth_month: null,
        birth_year: null,
        birthday_notify_days_before: null,
        pronouns: 'she/her',
        relationship: 'friend',
      })
    })

    test('the undo that clears a filled birthday clears the reminder the merge filled with it, even changed', async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { name: 'Anna' })
      const bo = await insertPerson(user, {
        birth_day: 12,
        birth_month: 4,
        birthday_notify_days_before: 3,
        name: 'Bo',
      })
      await mergePeople(user, bo.id, anna.id)
      await updatePerson(user, anna.id, { birthday_notify_days_before: 7 })
      await restorePerson(user, bo.id)
      expect(await getPerson(user, anna.id)).toMatchObject({
        birth_day: null,
        birth_month: null,
        birthday_notify_days_before: null,
      })

      await mergePeople(user, bo.id, anna.id)
      await updatePerson(user, anna.id, { birth_day: 13, birthday_notify_days_before: 7 })
      await restorePerson(user, bo.id)
      expect(await getPerson(user, anna.id)).toMatchObject({
        birth_day: 13,
        birth_month: 4,
        birthday_notify_days_before: 7,
      })
    })

    test('takes only the year of the same birthday, and the notification only when the birthdays agree', async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { birth_day: 12, birth_month: 4, name: 'Anna' })
      const bo = await insertPerson(user, {
        birth_day: 12,
        birth_month: 4,
        birth_year: 1990,
        birthday_notify_days_before: 2,
        name: 'Bo',
      })
      const first = await mergePeople(user, bo.id, anna.id)
      if (first.status !== 'merged') throw new Error(first.status)
      expect(first.log.filled).toEqual({ birth_year: 1990, birthday_notify_days_before: 2 })
      expect(first.target).toMatchObject({ birth_day: 12, birth_month: 4, birth_year: 1990 })
      await restorePerson(user, bo.id)
      expect(await getPerson(user, anna.id)).toMatchObject({
        birth_day: 12,
        birth_month: 4,
        birth_year: null,
        birthday_notify_days_before: null,
      })

      const cy = await insertPerson(user, { birth_day: 3, birth_month: 5, name: 'Cy' })
      const di = await insertPerson(user, {
        birth_day: 12,
        birth_month: 4,
        birthday_notify_days_before: 1,
        name: 'Di',
      })
      const second = await mergePeople(user, di.id, cy.id)
      if (second.status !== 'merged') throw new Error(second.status)
      expect(second.log.filled).toEqual({})
      expect(second.target).toMatchObject({ birth_day: 3, birth_month: 5, birthday_notify_days_before: null })
    })

    test("a handle the merge gave the target does not block the undo; another person's does", async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { name: 'Anna' })
      const bo = await insertPerson(user, { actor_uri: ACTOR, name: 'Bo' })
      await mergePeople(user, bo.id, anna.id)
      expect((await getLivePersonByActor(user, ACTOR))?.id).toBe(anna.id)
      await updatePerson(user, anna.id, { actor_uri: null })
      const cy = await insertPerson(user, { actor_uri: ACTOR, name: 'Cy' })
      expect(await restorePerson(user, bo.id)).toMatchObject({ holder: { id: cy.id }, status: 'actor_taken' })
      expect(await getPerson(user, bo.id)).toBeNull()
      await updatePerson(user, cy.id, { actor_uri: null })
      expect(await restorePerson(user, bo.id)).toMatchObject({ status: 'restored' })
    })

    test('a chain is undone newest first', async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { name: 'Anna' })
      const bo = await insertPerson(user, { name: 'Bo' })
      const cy = await insertPerson(user, { name: 'Cy' })
      const walk = await insertActivity(user, '2026-11-01T10:00:00Z')
      await addActivityPeople(user, walk, [anna.id])
      await mergePeople(user, anna.id, bo.id)
      await mergePeople(user, bo.id, cy.id)
      expect(await linkedPeople(user, walk)).toEqual([cy.id])

      expect(await restorePerson(user, anna.id)).toMatchObject({
        into: { id: cy.id },
        person: { id: anna.id },
        status: 'target_merged',
        target: { id: bo.id },
      })
      expect(await getPerson(user, anna.id)).toBeNull()
      expect(await restorePerson(user, bo.id)).toMatchObject({ status: 'restored' })
      expect(await linkedPeople(user, walk)).toEqual([bo.id])
      expect(await restorePerson(user, anna.id)).toMatchObject({ status: 'restored' })
      expect(await linkedPeople(user, walk)).toEqual([anna.id])
    })

    test('undo works while the target is deleted, and after it was purged the source restores bare', async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { name: 'Anna' })
      const bo = await insertPerson(user, { name: 'Bo' })
      const walk = await insertActivity(user, '2026-11-01T10:00:00Z')
      await addActivityPeople(user, walk, [bo.id])
      await mergePeople(user, bo.id, anna.id)
      await softDeletePerson(user, anna.id)
      expect(await restorePerson(user, bo.id)).toMatchObject({ status: 'restored' })
      expect(await linkedPeople(user, walk)).toEqual([bo.id])

      await restorePerson(user, anna.id)
      await mergePeople(user, bo.id, anna.id)
      await purgePerson(user, anna.id)
      expect(await getPerson(user, bo.id, { include_deleted: true })).toMatchObject({ merged_into: null })
      expect(await restorePerson(user, bo.id)).toMatchObject({ status: 'restored' })
      expect(await linkedPeople(user, walk)).toEqual([])
    })

    test('purging the source leaves what moved on the target and takes what stayed', async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { name: 'Anna' })
      const bo = await insertPerson(user, { name: 'Bo' })
      const walk = await insertActivity(user, '2026-11-01T10:00:00Z')
      await addActivityPeople(user, walk, [bo.id])
      await insertPersonDate(user, anna.id, { day: 1, kind: 'other', label: 'Same', month: 1 })
      const stays = await insertPersonDate(user, bo.id, { day: 1, kind: 'other', label: 'Same', month: 1 })
      const note = await insertNote(user, 'person', bo.id, 'Likes tea')
      await mergePeople(user, bo.id, anna.id)
      expect(await purgePerson(user, bo.id)).toBe(true)
      expect(await linkedPeople(user, walk)).toEqual([anna.id])
      expect((await getNoteById(user, note.id))?.entity_id).toBe(anna.id)
      expect(await getPersonDate(user, bo.id, stays.id)).toBeNull()
      expect(await listPersonDates(user, anna.id)).toHaveLength(1)
    })
  })
})
