import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { getUserSettings, insertScreentimeCategory, upsertUserSettings } from '../db/index.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { recategorizeAll, removeCategory } from './screentime-categories.ts'

const CONTAINER_TIMEOUT = 120_000

describe('removeCategory (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('drops the icons of the category and its descendants, keeping the others', async () => {
    const user = getTestUser()
    const work = await insertScreentimeCategory(user, { name: ['Work'], rule_type: 'none' })
    const programming = await insertScreentimeCategory(user, {
      name: ['Work', 'Programming'],
      rule_regex: 'vscode',
      rule_type: 'regex',
    })
    const media = await insertScreentimeCategory(user, { name: ['Media'], rule_type: 'none' })
    await upsertUserSettings(user, {
      item_icons: {
        'activity:sleep': '😴',
        [`category:${media.id}`]: '🎬',
        [`category:${programming.id}`]: '💻',
        [`category:${work.id}`]: '💼',
      },
    })

    expect(await removeCategory(user, work.id)).toBe(2)
    await recategorizeAll(user)

    expect((await getUserSettings(user))?.item_icons).toEqual({
      'activity:sleep': '😴',
      [`category:${media.id}`]: '🎬',
    })
  })

  test('writes no settings when the deleted categories have no icon', async () => {
    const user = getTestUser()
    const work = await insertScreentimeCategory(user, { name: ['Work'], rule_type: 'none' })

    expect(await removeCategory(user, work.id)).toBe(1)
    await recategorizeAll(user)

    expect(await getUserSettings(user)).toBeNull()
  })
})
