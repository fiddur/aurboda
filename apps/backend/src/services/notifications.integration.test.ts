import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { getNotificationPreference, upsertNotificationPreference } from '../db/notifications.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { notificationStore, setNotificationTypePreference } from './notifications.ts'

const CONTAINER_TIMEOUT = 120_000

describe('notification type preferences (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('two concurrent partial updates of one type both land', async () => {
    const user = getTestUser()
    await Promise.all([
      setNotificationTypePreference(notificationStore, user, 'feed_mention', false, { in_app: false }),
      setNotificationTypePreference(notificationStore, user, 'feed_mention', false, { push: false }),
    ])
    expect(await getNotificationPreference(user, 'feed_mention')).toMatchObject({
      in_app: false,
      push: false,
    })
  })

  test("a split-off type's first switch keeps the other at what it followed from the older type", async () => {
    const user = getTestUser()
    await upsertNotificationPreference(user, 'challenge_comment', { in_app: true, push: false })
    expect(
      await setNotificationTypePreference(notificationStore, user, 'challenge_reply', false, {
        in_app: false,
      }),
    ).toMatchObject({ in_app: false, push: false, type: 'challenge_reply' })
    expect(
      await setNotificationTypePreference(notificationStore, user, 'challenge_reply', false, { push: true }),
    ).toMatchObject({ in_app: false, push: true })
  })
})
