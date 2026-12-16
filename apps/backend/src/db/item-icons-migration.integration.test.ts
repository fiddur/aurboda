import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { getDbForUser } from './connection.ts'
import { rekeyStoredItemIcons } from './item-icons-migration.ts'

const CONTAINER_TIMEOUT = 120_000

const storedSettings = async (): Promise<Record<string, unknown> | undefined> => {
  const db = await getDbForUser(getTestUser())
  return (await db.query(`SELECT settings FROM user_settings LIMIT 1`)).rows[0]?.settings
}

describe('rekeyStoredItemIcons', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
    const db = await getDbForUser(getTestUser())
    await db.query(`DELETE FROM screentime_categories`)
    await db.query(`DELETE FROM activity_type_definitions WHERE is_builtin = false`)
  })

  const seedItems = async (): Promise<{ work: string; programming: string }> => {
    const db = await getDbForUser(getTestUser())
    await db.query(
      `INSERT INTO activity_type_definitions (name, display_name, aliases)
       VALUES ('evening_stroll', 'Evening Stroll', '{evening walk}'), ('l_pning', 'Löpning', '{}')`,
    )
    const insertCategory = async (name: string[]): Promise<string> =>
      (await db.query(`INSERT INTO screentime_categories (name) VALUES ($1) RETURNING id`, [name])).rows[0]
        .id as string
    return {
      programming: await insertCategory(['Work', 'Programming']),
      work: await insertCategory(['Work']),
    }
  }

  test('re-keys a mixed map by id, drops what names no item, and a second run changes nothing', async () => {
    const { programming, work } = await seedItems()
    const db = await getDbForUser(getTestUser())
    await db.query(`INSERT INTO user_settings (settings) VALUES ($1)`, [
      {
        item_icons: {
          'Evening Walk': '🚶',
          Löpning: '🏃',
          Nowhere: '❓',
          'activity:sleep': '😴',
          'category:Gone': '❓',
          'category:Work': '💼',
          'category:work > programming': '💻',
          'exercise:Running': '🏃',
          'meal:lunch': '🥗',
        },
        timezone: 'Europe/Stockholm',
      },
    ])

    expect(await rekeyStoredItemIcons(db)).toEqual({ discarded: 0, dropped: 2, rekeyed: 4 })
    const expected = {
      'activity:evening_stroll': '🚶',
      'activity:l_pning': '🏃',
      'activity:sleep': '😴',
      [`category:${programming}`]: '💻',
      [`category:${work}`]: '💼',
      'exercise:Running': '🏃',
      'meal:lunch': '🥗',
    }
    expect(await storedSettings()).toEqual({ item_icons: expected, timezone: 'Europe/Stockholm' })

    expect(await rekeyStoredItemIcons(db)).toEqual({ discarded: 0, dropped: 0, rekeyed: 0 })
    expect((await storedSettings())?.item_icons).toEqual(expected)
  })

  test('is a no-op without a settings row', async () => {
    const db = await getDbForUser(getTestUser())
    expect(await rekeyStoredItemIcons(db)).toEqual({ discarded: 0, dropped: 0, rekeyed: 0 })
    expect(await storedSettings()).toBeUndefined()
  })

  test('counts a name key that loses to the id key already stored as discarded, not re-keyed', async () => {
    await seedItems()
    const db = await getDbForUser(getTestUser())
    await db.query(`INSERT INTO user_settings (settings) VALUES ($1)`, [
      { item_icons: { 'Evening Walk': '🚶', 'activity:evening_stroll': '🌙' } },
    ])

    expect(await rekeyStoredItemIcons(db)).toEqual({ discarded: 1, dropped: 0, rekeyed: 0 })
    expect((await storedSettings())?.item_icons).toEqual({ 'activity:evening_stroll': '🌙' })
  })

  test('moves a map stored only as tag_icons into item_icons', async () => {
    await seedItems()
    const db = await getDbForUser(getTestUser())
    await db.query(`INSERT INTO user_settings (settings) VALUES ($1)`, [
      { tag_icons: { 'Evening Walk': '🚶', 'activity:sleep': '😴' } },
    ])

    expect(await rekeyStoredItemIcons(db)).toEqual({ discarded: 0, dropped: 0, rekeyed: 1 })
    expect(await storedSettings()).toEqual({
      item_icons: { 'activity:evening_stroll': '🚶', 'activity:sleep': '😴' },
    })
  })
})
