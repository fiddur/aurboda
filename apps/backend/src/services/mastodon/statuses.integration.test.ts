import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import type { FeedDeliver } from '../../routes/feed-router.ts'

import { getFeedPostById, listFeedPosts, upsertProfileAvatar, upsertTimelineEntry } from '../../db/index.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { createReplyPublisher } from '../feed-reactions.ts'
import {
  createStatus,
  createStatusDeps,
  deleteStatus,
  editStatus,
  getAccount,
  getContext,
  getStatus,
  type StatusResult,
} from './statuses.ts'

const CONTAINER_TIMEOUT = 120_000
const ORIGIN = 'https://aurboda.example'

const setup = () => {
  const hooks = { createdReply: vi.fn(), createdText: vi.fn(), deleted: vi.fn(), updatedText: vi.fn() }
  const deliver = hooks as unknown as FeedDeliver
  const createContext = () => {
    throw new Error('went to the network')
  }
  const deps = createStatusDeps({
    deliver,
    isDeletedUser: () => false,
    publishReply: createReplyPublisher(
      { federation: { createContext } as never, hasLocalAccount: async () => true, origin: ORIGIN },
      deliver,
    ),
    webHost: ORIGIN,
  })
  return { app: { client_id: 'aur_app', user: getTestUser() }, deps, hooks }
}

const valueOf = <T>(result: StatusResult<T>): T => {
  if (!result.ok) throw new Error(`${result.code}: ${result.error}`)
  return result.value
}

describe('statuses of a connected app, stored', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('is published once, edited, answered and deleted', async () => {
    const { app, deps, hooks } = setup()
    const { user } = app
    const publish = () => createStatus(deps, app, { status: 'A #comment' }, 'key-1')
    const [first, second] = (await Promise.all([publish(), publish()])).map(valueOf)
    expect(second).toEqual(first)
    expect(first.edited_at).toBeNull()
    expect(hooks.createdText).toHaveBeenCalledOnce()
    const postId = first.id.slice(user.length + 1)
    expect(await getFeedPostById(user, postId)).toMatchObject({ app_client_id: 'aur_app', tags: ['comment'] })

    const edited = valueOf(await editStatus(deps, app, first.id, 'Better'))
    expect(edited).toMatchObject({ content: '<p>Better</p>', edited_at: expect.any(String) })
    expect(hooks.updatedText).toHaveBeenCalledOnce()

    const reply = valueOf(
      await createStatus(deps, app, { in_reply_to_id: first.id, status: 'More' }, undefined),
    )
    expect(hooks.createdReply).toHaveBeenCalledOnce()
    const held = await upsertTimelineEntry(user, {
      actor_uri: 'https://mastodon.example/users/bo',
      content: '<p>Yes</p>',
      in_reply_to_uri: reply.uri,
      object_uri: 'https://mastodon.example/notes/1',
      published_at: new Date(),
      visibility: 'public',
    })
    const { descendants } = valueOf(await getContext(deps, first.id))
    expect(descendants.map((status) => [status.id, status.in_reply_to_id])).toEqual([
      [reply.id, first.id],
      [`r.${user}.${held.id}`, reply.id],
    ])
    expect(valueOf(await getContext(deps, reply.id)).ancestors).toEqual([edited])

    expect(valueOf(await deleteStatus(deps, app, first.id)).id).toBe(first.id)
    expect(hooks.deleted).toHaveBeenCalledOnce()
    expect(await getStatus(deps, first.id)).toMatchObject({ code: 404, ok: false })
    expect((await listFeedPosts(user, 10)).map((post) => `${user}.${post.id}`)).toEqual([reply.id])
  })

  test('the account shows the picture the person has now', async () => {
    const { app, deps } = setup()
    const avatar = `${ORIGIN}/u/${app.user}/avatar.png`
    expect(await getAccount(deps, app.user)).toMatchObject({ avatar, display_name: '', username: app.user })
    await upsertProfileAvatar(app.user, 'image/png', Buffer.from('png'))
    expect((await getAccount(deps, app.user)).avatar_static).toMatch(/avatar\.png\?v=\d+$/)
  })
})
