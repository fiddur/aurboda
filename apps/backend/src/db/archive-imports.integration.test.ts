import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  _ITEMS_IN_RANGE_SQL,
  createArchiveImportRun,
  findArchiveImportItemsInRange,
  findCompletedArchiveImportItems,
  getArchiveImportItem,
  getArchiveImportItems,
  getArchiveImportRun,
  listArchiveImportItems,
  listArchiveImportRuns,
  listIndexedArchiveImportItems,
  mergeArchiveImportIndexItemData,
  setArchiveImportItemOutcome,
  setArchiveImportItemOutcomes,
  updateArchiveImportRun,
  upsertArchiveImportIndexItems,
} from './archive-imports.ts'
import { withUserTransaction } from './connection.ts'

const CONTAINER_TIMEOUT = 120_000
const ACTIVITY_ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427'

describe('archive imports', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('creates an open run with zero counts, and reads it back', async () => {
    const user = getTestUser()
    const run = await createArchiveImportRun(user, 'strava')

    expect(run).toMatchObject({
      completed_at: null,
      counts: { duplicate: 0, failed: 0, imported: 0, indexed: 0, skipped: 0, updated: 0 },
      source: 'strava',
      status: 'open',
      warnings: [],
    })
    expect(run.created_at).toBeInstanceOf(Date)
    expect(await getArchiveImportRun(user, run.id)).toEqual(run)
  })

  test('an unknown run is null', async () => {
    expect(await getArchiveImportRun(getTestUser(), ACTIVITY_ID)).toBeNull()
  })

  test('starting a run abandons the open run of the same source', async () => {
    const user = getTestUser()
    const first = await createArchiveImportRun(user, 'strava')
    const second = await createArchiveImportRun(user, 'strava')

    expect((await getArchiveImportRun(user, first.id))?.status).toBe('abandoned')
    expect((await getArchiveImportRun(user, second.id))?.status).toBe('open')
  })

  test('runs of the same source and another origin stay open side by side', async () => {
    const user = getTestUser()
    const manual = await createArchiveImportRun(user, 'activity_files')
    const dropbox = await createArchiveImportRun(user, 'activity_files', 'dropbox')
    const webhook = await createArchiveImportRun(user, 'activity_files', 'wahoo_webhook')
    const nextDropbox = await createArchiveImportRun(user, 'activity_files', 'dropbox')

    expect((await getArchiveImportRun(user, manual.id))?.status).toBe('open')
    expect((await getArchiveImportRun(user, webhook.id))?.status).toBe('open')
    expect((await getArchiveImportRun(user, dropbox.id))?.status).toBe('abandoned')
    expect((await getArchiveImportRun(user, nextDropbox.id))?.status).toBe('open')
  })

  test('lists runs newest first, by source and up to the limit', async () => {
    const user = getTestUser()
    const first = await createArchiveImportRun(user, 'strava')
    const second = await createArchiveImportRun(user, 'strava')

    expect((await listArchiveImportRuns(user, { limit: 10 })).map((run) => run.id)).toEqual([
      second.id,
      first.id,
    ])
    expect((await listArchiveImportRuns(user, { limit: 1, source: 'strava' })).map((run) => run.id)).toEqual([
      second.id,
    ])
  })

  test('sets warnings and status; completing stamps completed_at', async () => {
    const user = getTestUser()
    const run = await createArchiveImportRun(user, 'strava')

    await updateArchiveImportRun(user, run.id, { warnings: ['one Distance column'] })
    const warned = await getArchiveImportRun(user, run.id)
    expect(warned).toMatchObject({ completed_at: null, status: 'open', warnings: ['one Distance column'] })

    await updateArchiveImportRun(user, run.id, { status: 'completed' })
    const completed = await getArchiveImportRun(user, run.id)
    expect(completed).toMatchObject({ status: 'completed', warnings: ['one Distance column'] })
    expect(completed?.completed_at).toBeInstanceOf(Date)
  })

  test('index items are recorded as indexed, counted, and keep a later outcome on re-upsert', async () => {
    const user = getTestUser()
    const run = await createArchiveImportRun(user, 'strava')

    await upsertArchiveImportIndexItems(user, run.id, [
      { data: { activity_id: '1' }, key: 'activities/1.fit.gz' },
      { data: { activity_id: '2' }, key: 'row:2' },
      { data: { activity_id: '2', name: 'later' }, key: 'row:2' },
    ])
    await setArchiveImportItemOutcome(user, run.id, {
      activity_id: ACTIVITY_ID,
      key: 'activities/1.fit.gz',
      message: 'done',
      outcome: 'imported',
    })
    await upsertArchiveImportIndexItems(user, run.id, [
      { data: { activity_id: '1', name: 'changed' }, key: 'activities/1.fit.gz' },
      { data: { activity_id: '2', name: 'again' }, key: 'row:2' },
    ])

    const imported = await getArchiveImportItem(user, run.id, 'activities/1.fit.gz')
    expect(imported).toMatchObject({
      activity_id: ACTIVITY_ID,
      data: { activity_id: '1' },
      message: 'done',
      outcome: 'imported',
      run_id: run.id,
    })
    expect(await getArchiveImportItem(user, run.id, 'row:2')).toMatchObject({
      activity_id: null,
      data: { activity_id: '2', name: 'again' },
      message: null,
      outcome: 'indexed',
    })
    expect((await getArchiveImportRun(user, run.id))?.counts).toEqual({
      duplicate: 0,
      failed: 0,
      imported: 1,
      indexed: 1,
      skipped: 0,
      updated: 0,
    })
  })

  test('an unknown item is null; items are read in bulk by key', async () => {
    const user = getTestUser()
    const run = await createArchiveImportRun(user, 'strava')
    await upsertArchiveImportIndexItems(user, run.id, [
      { data: null, key: 'a' },
      { data: null, key: 'b' },
      { data: null, key: 'c' },
    ])

    expect(await getArchiveImportItem(user, run.id, 'x')).toBeNull()
    expect(
      (await getArchiveImportItems(user, run.id, ['a', 'c', 'x'])).map((item) => item.key).sort(),
    ).toEqual(['a', 'c'])
    expect(await getArchiveImportItems(user, run.id, [])).toEqual([])
  })

  test('sets outcomes in bulk, recording items not seen before', async () => {
    const user = getTestUser()
    const run = await createArchiveImportRun(user, 'strava')
    await upsertArchiveImportIndexItems(user, run.id, [{ data: { activity_id: '1' }, key: 'a' }])

    await setArchiveImportItemOutcomes(user, run.id, [
      { key: 'a', message: 'Already in Aurboda', outcome: 'duplicate' },
      { key: 'activities/9.gpx', message: 'Not listed in activities.csv', outcome: 'skipped' },
    ])

    expect(await getArchiveImportItem(user, run.id, 'a')).toMatchObject({
      data: { activity_id: '1' },
      message: 'Already in Aurboda',
      outcome: 'duplicate',
    })
    expect(await getArchiveImportItem(user, run.id, 'activities/9.gpx')).toMatchObject({
      data: null,
      outcome: 'skipped',
    })
    await setArchiveImportItemOutcomes(user, run.id, [])
  })

  test('lists items by outcome up to the limit, and the ones still indexed with their data', async () => {
    const user = getTestUser()
    const run = await createArchiveImportRun(user, 'strava')
    await upsertArchiveImportIndexItems(user, run.id, [
      { data: { n: 1 }, key: 'b' },
      { data: { n: 2 }, key: 'a' },
      { data: { n: 3 }, key: 'c' },
    ])
    await setArchiveImportItemOutcome(user, run.id, { key: 'c', message: 'bad', outcome: 'failed' })

    expect(
      (await listArchiveImportItems(user, run.id, { limit: 10, outcome: 'failed' })).map((i) => i.key),
    ).toEqual(['c'])
    expect(await listArchiveImportItems(user, run.id, { limit: 2 })).toHaveLength(2)
    expect(
      (await listIndexedArchiveImportItems(user, run.id)).map((item) => ({ data: item.data, key: item.key })),
    ).toEqual([
      { data: { n: 2 }, key: 'a' },
      { data: { n: 1 }, key: 'b' },
    ])
    expect((await listIndexedArchiveImportItems(user, run.id, 1)).map((item) => item.key)).toEqual(['a'])
  })

  test('finds the items whose data holds a number in range, whatever their outcome', async () => {
    const user = getTestUser()
    const run = await createArchiveImportRun(user, 'garmin')
    const other = await createArchiveImportRun(user, 'strava')
    await upsertArchiveImportIndexItems(user, run.id, [
      { data: { start_ms: 1000 }, key: 'b' },
      { data: { start_ms: 2000 }, key: 'a' },
      { data: { start_ms: 5000 }, key: 'c' },
      { data: { start_ms: '1500' }, key: 'd' },
      { data: { name: 'x' }, key: 'e' },
      { data: null, key: 'f' },
    ])
    await upsertArchiveImportIndexItems(user, other.id, [{ data: { start_ms: 1500 }, key: 'g' }])
    await setArchiveImportItemOutcome(user, run.id, { key: 'a', outcome: 'imported' })

    const found = await findArchiveImportItemsInRange(user, run.id, 1000, 2000)

    expect(found.map((item) => ({ key: item.key, outcome: item.outcome }))).toEqual([
      { key: 'a', outcome: 'imported' },
      { key: 'b', outcome: 'indexed' },
    ])
    expect(await findArchiveImportItemsInRange(user, run.id, 3000, 4000)).toEqual([])
  })

  test('an item whose start_ms is not a number is stored, and the start query uses its index', async () => {
    const user = getTestUser()
    const run = await createArchiveImportRun(user, 'garmin')
    await upsertArchiveImportIndexItems(user, run.id, [
      { data: { start_ms: 'not a number' }, key: 'a' },
      { data: { start_ms: 1500 }, key: 'b' },
    ])

    expect((await findArchiveImportItemsInRange(user, run.id, 1000, 2000)).map((item) => item.key)).toEqual([
      'b',
    ])
    const plan = await withUserTransaction(user, async (tx) => {
      await tx.query('SET LOCAL enable_seqscan = off')
      const result = await tx.query(`EXPLAIN ${_ITEMS_IN_RANGE_SQL}`, [run.id, 1000, 2000])
      return result.rows.map((row) => row['QUERY PLAN']).join('\n')
    })
    expect(plan).toContain('idx_archive_import_items_start_ms')
  })

  test('finds the item each key last had in a completed run of the source', async () => {
    const user = getTestUser()
    const first = await createArchiveImportRun(user, 'garmin')
    await setArchiveImportItemOutcomes(user, first.id, [
      { key: 'a.fit', message: 'No activity in a.fit', outcome: 'skipped' },
      { key: 'b.fit', message: 'No activity in b.fit', outcome: 'skipped' },
    ])
    await updateArchiveImportRun(user, first.id, { status: 'completed' })
    const second = await createArchiveImportRun(user, 'garmin')
    await setArchiveImportItemOutcomes(user, second.id, [
      { key: 'b.fit', message: 'boom', outcome: 'failed' },
      { key: 'c.fit', message: 'No activity in c.fit', outcome: 'skipped' },
    ])
    await updateArchiveImportRun(user, second.id, { status: 'completed' })
    const open = await createArchiveImportRun(user, 'garmin')
    await setArchiveImportItemOutcomes(user, open.id, [
      { key: 'd.fit', message: 'No activity in d.fit', outcome: 'skipped' },
    ])
    const strava = await createArchiveImportRun(user, 'strava')
    await setArchiveImportItemOutcomes(user, strava.id, [
      { key: 'e.fit', message: 'No activity in e.fit', outcome: 'skipped' },
    ])
    await updateArchiveImportRun(user, strava.id, { status: 'completed' })

    const found = await findCompletedArchiveImportItems(user, 'garmin', [
      'a.fit',
      'b.fit',
      'c.fit',
      'd.fit',
      'e.fit',
      'f.fit',
    ])

    expect(found.map(({ key, message, outcome, run_id }) => ({ key, message, outcome, run_id }))).toEqual([
      { key: 'a.fit', message: 'No activity in a.fit', outcome: 'skipped', run_id: first.id },
      { key: 'b.fit', message: 'boom', outcome: 'failed', run_id: second.id },
      { key: 'c.fit', message: 'No activity in c.fit', outcome: 'skipped', run_id: second.id },
    ])
    expect(await findCompletedArchiveImportItems(user, 'garmin', [])).toEqual([])
  })

  test('merges data into index items from several files, keeping an outcome already set', async () => {
    const user = getTestUser()
    const run = await createArchiveImportRun(user, 'google')
    await mergeArchiveImportIndexItemData(user, run.id, [
      { data: { stages: [{ stage: 'LIGHT' }] }, key: 'sleep:1' },
      { data: { score: { overall_score: 80 } }, key: 'sleep:1' },
      { data: { stages: [] }, key: 'sleep:2' },
    ])
    await mergeArchiveImportIndexItemData(user, run.id, [
      { data: { sleep: { sleep_id: '1' } }, key: 'sleep:1' },
    ])
    await setArchiveImportItemOutcome(user, run.id, { key: 'sleep:2', outcome: 'skipped' })
    await mergeArchiveImportIndexItemData(user, run.id, [
      { data: { sleep: { sleep_id: '2' } }, key: 'sleep:2' },
    ])

    expect(await getArchiveImportItem(user, run.id, 'sleep:1')).toMatchObject({
      data: { score: { overall_score: 80 }, sleep: { sleep_id: '1' }, stages: [{ stage: 'LIGHT' }] },
      outcome: 'indexed',
    })
    expect(await getArchiveImportItem(user, run.id, 'sleep:2')).toMatchObject({
      data: { sleep: { sleep_id: '2' }, stages: [] },
      outcome: 'skipped',
    })
    await mergeArchiveImportIndexItemData(user, run.id, [])
    expect((await getArchiveImportRun(user, run.id))?.counts).toMatchObject({ indexed: 1, skipped: 1 })
  })

  test('items belong to their run', async () => {
    const user = getTestUser()
    const first = await createArchiveImportRun(user, 'strava')
    const second = await createArchiveImportRun(user, 'strava')
    await upsertArchiveImportIndexItems(user, first.id, [{ data: null, key: 'a' }])

    expect(await getArchiveImportItem(user, second.id, 'a')).toBeNull()
    expect((await getArchiveImportRun(user, second.id))?.counts.indexed).toBe(0)
  })
})
