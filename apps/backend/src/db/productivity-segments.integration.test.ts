import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import type { ProductivitySegmentRow } from './productivity-segments.ts'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { query, withUserTransaction } from './connection.ts'
import {
  getProductivitySegments,
  getProductivitySegmentSources,
  getSegmentedProductivityIds,
  replaceProductivitySegments,
} from './productivity-segments.ts'
import { deleteProductivityRecord, insertProductivity } from './productivity.ts'

const start = new Date('2024-01-15T10:00:00Z')

const insert = (user: string) =>
  insertProductivity(user, [
    {
      activity: 'Firefox',
      browser_segments: [{ duration_sec: 60, hostname: 'a.example', offset_sec: 0, path: '/x' }],
      device_name: 'laptop',
      duration_sec: 120,
      end_time: new Date(+start + 120_000),
      source: 'activitywatch',
      start_time: start,
      title: 'Window',
    },
    {
      activity: 'vscode',
      device_name: 'laptop',
      duration_sec: 60,
      end_time: new Date(+start + 60_000),
      source: 'activitywatch',
      start_time: start,
    },
    {
      activity: 'Chromium',
      browser_segments: [],
      device_name: 'laptop',
      duration_sec: 60,
      end_time: new Date(+start + 60_000),
      source: 'activitywatch',
      start_time: start,
    },
  ])

const idOf = async (user: string, activity: string): Promise<string> =>
  (await query(user, 'SELECT id FROM productivity WHERE activity = $1', [activity])).rows[0].id

const row = (
  id: string,
  offset: number,
  partial: Partial<ProductivitySegmentRow> = {},
): ProductivitySegmentRow => ({
  duration_sec: 60,
  end_time: new Date(+start + (offset + 60) * 1000),
  productivity_id: id,
  resolved_category: null,
  start_time: new Date(+start + offset * 1000),
  ...partial,
})

describe('productivity segments', () => {
  beforeAll(startTestDb, 120_000)
  afterAll(stopTestDb)
  beforeEach(cleanTestDb)

  test('getProductivitySegmentSources returns the records as stored', async () => {
    const user = getTestUser()
    await insert(user)
    const id = await idOf(user, 'Firefox')

    const sources = await withUserTransaction(user, (tx) => getProductivitySegmentSources(tx, [id]))

    expect(sources).toEqual([
      {
        activity: 'Firefox',
        browser_segments: [{ duration_sec: 60, hostname: 'a.example', offset_sec: 0, path: '/x' }],
        duration_sec: 120,
        id,
        start_time: start,
        title: 'Window',
      },
    ])
    expect(await withUserTransaction(user, (tx) => getProductivitySegmentSources(tx, []))).toEqual([])
  })

  test('replaceProductivitySegments replaces the rows of the given records only', async () => {
    const user = getTestUser()
    await insert(user)
    const firefox = await idOf(user, 'Firefox')
    const vscode = await idOf(user, 'vscode')

    await withUserTransaction(user, (tx) =>
      replaceProductivitySegments(
        tx,
        [firefox, vscode],
        [
          row(firefox, 0, {
            context: 'a.example',
            resolved_category: ['Has "quotes"', 'a,comma'],
            title: 'Tab',
          }),
          row(firefox, 60, { title: 'Window' }),
          row(vscode, 0),
        ],
      ),
    )
    await withUserTransaction(user, (tx) => replaceProductivitySegments(tx, [vscode], []))

    expect(await withUserTransaction(user, (tx) => getProductivitySegments(tx, [firefox, vscode]))).toEqual([
      row(firefox, 0, { context: 'a.example', resolved_category: ['Has "quotes"', 'a,comma'], title: 'Tab' }),
      row(firefox, 60, { title: 'Window' }),
    ])
  })

  test('deleting a record for good removes its rows', async () => {
    const user = getTestUser()
    await insert(user)
    const firefox = await idOf(user, 'Firefox')
    await withUserTransaction(user, (tx) => replaceProductivitySegments(tx, [firefox], [row(firefox, 0)]))

    await query(user, 'DELETE FROM productivity WHERE id = $1', [firefox])

    expect(await withUserTransaction(user, (tx) => getProductivitySegments(tx, [firefox]))).toEqual([])
  })

  test('getSegmentedProductivityIds finds the live records of the batch that have or had segments', async () => {
    const user = getTestUser()
    await insert(user)
    const firefox = await idOf(user, 'Firefox')
    const chromium = await idOf(user, 'Chromium')

    const found = await withUserTransaction(user, (tx) => getSegmentedProductivityIds(tx, 'laptop', [start]))
    expect(found.sort()).toEqual([firefox, chromium].sort())
    expect(
      await withUserTransaction(user, (tx) => getSegmentedProductivityIds(tx, 'phone', [start])),
    ).toEqual([])
    expect(
      await withUserTransaction(user, (tx) =>
        getSegmentedProductivityIds(tx, 'laptop', [new Date(+start + 1)]),
      ),
    ).toEqual([])

    await deleteProductivityRecord(user, firefox)
    expect(
      await withUserTransaction(user, (tx) => getSegmentedProductivityIds(tx, 'laptop', [start])),
    ).toEqual([chromium])
  })
})
