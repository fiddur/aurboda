import type { MastodonStatus } from '@aurboda/api-spec'

import { randomUUID } from 'node:crypto'
import { describe, expect, test, vi } from 'vitest'

import type { FeedPostRecord } from '../../db/index.ts'
import type { EditFeedPostResult } from '../feed-post-edit.ts'
import type { PublishReply } from '../feed-reactions.ts'

import { createFakeStatusStore, feedPostRecord } from '../../test/fake-status-store.ts'
import {
  createStatus,
  deleteStatus,
  editStatus,
  getContext,
  getStatus,
  MAX_ANCESTORS,
  MAX_DESCENDANT_LEVELS,
  MAX_DESCENDANTS,
  type StatusDeps,
  type StatusResult,
} from './statuses.ts'

const ORIGIN = 'https://aurboda.example'
const APP = { client_id: 'aur_app', user: 'alice' }

const setup = (over: Partial<StatusDeps> = {}) => {
  const fake = createFakeStatusStore(['alice', 'bob'])
  const publishReply = vi.fn<PublishReply>(async (user, target, body, store) => {
    const stored = await store?.(user, {
      ...body,
      in_reply_to_actor_uri: target.actor_uri,
      in_reply_to_handle: target.handle,
      in_reply_to_uri: target.object_uri,
      tags: [],
    })
    return stored ? { ok: true, record: stored.record } : { error: 'no store', ok: false, status: 502 }
  })
  const deps = {
    deliverText: vi.fn<StatusDeps['deliverText']>(),
    editPost: vi.fn(
      async (_user: string, post: FeedPostRecord, message: string): Promise<EditFeedPostResult> => ({
        ok: true,
        record: { ...post, message, updated_at: new Date(post.created_at.getTime() + 60_000) },
      }),
    ),
    isDeletedUser: () => false,
    origin: ORIGIN,
    publishReply,
    removePost: vi.fn(async () => true),
    store: fake.store,
    ...over,
  } satisfies StatusDeps
  return { ...fake, deps }
}

const uriOf = (user: string, post: FeedPostRecord) => `${ORIGIN}/users/${user}/feed/${post.id}`

const valueOf = <T>(result: StatusResult<T>): T => {
  if (!result.ok) throw new Error(`${result.code}: ${result.error}`)
  return result.value
}

const codeOf = (result: StatusResult<unknown>) => (result.ok ? 200 : result.code)

describe('createStatus', () => {
  test('publishes a text post marked with the app, tagged only as typed, and delivers it', async () => {
    const { deps, posts } = setup()
    const status = valueOf(await createStatus(deps, APP, { status: 'Hello #World' }, undefined))
    const [post] = posts.get('alice') ?? []
    expect(post).toMatchObject({
      app_client_id: 'aur_app',
      kind: 'text',
      message: 'Hello #World',
      tags: ['world'],
      visibility: 'public',
    })
    expect(status).toMatchObject({ id: `alice.${post.id}`, visibility: 'public' })
    expect(deps.deliverText).toHaveBeenCalledExactlyOnceWith('alice', post)
  })

  test('stores private as followers and answers it as private', async () => {
    const { deps, posts } = setup()
    const status = valueOf(await createStatus(deps, APP, { status: 'Hi', visibility: 'private' }, undefined))
    expect(posts.get('alice')?.[0].visibility).toBe('followers')
    expect(status.visibility).toBe('private')
  })

  test('answers a repeated key with the first status, delivering once', async () => {
    const { deps, posts } = setup()
    const first = valueOf(await createStatus(deps, APP, { status: 'One' }, 'k1'))
    const again = valueOf(await createStatus(deps, APP, { status: 'Two' }, 'k1'))
    expect(again).toEqual(first)
    const both = await Promise.all([
      createStatus(deps, APP, { status: 'Three' }, 'k2'),
      createStatus(deps, APP, { status: 'Three' }, 'k2'),
    ])
    expect(valueOf(both[0])).toEqual(valueOf(both[1]))
    expect(both.map((made) => made.ok && made.created).toSorted()).toEqual([false, true])
    expect(posts.get('alice')).toHaveLength(2)
    expect(deps.deliverText).toHaveBeenCalledTimes(2)
  })

  test('says whether the call made the post or found the one an earlier call made', async () => {
    const { addPost, deps } = setup()
    const parent = addPost('bob')
    const reply = { in_reply_to_id: `bob.${parent.id}`, status: 'Yes' }
    expect(await createStatus(deps, APP, { status: 'One' }, 'k1')).toMatchObject({ created: true })
    expect(await createStatus(deps, APP, { status: 'One' }, 'k1')).toMatchObject({ created: false })
    expect(await createStatus(deps, APP, reply, 'k2')).toMatchObject({ created: true })
    expect(await createStatus(deps, APP, reply, 'k2')).toMatchObject({ created: false })
  })

  test('refuses a key that is too long, and takes a blank one for none', async () => {
    const { deps, posts } = setup()
    expect(codeOf(await createStatus(deps, APP, { status: 'x' }, 'k'.repeat(256)))).toBe(422)
    expect(codeOf(await createStatus(deps, APP, { status: 'x' }, 'k'.repeat(255)))).toBe(200)
    await createStatus(deps, APP, { status: 'x' }, '')
    await createStatus(deps, APP, { status: 'x' }, '')
    expect(posts.get('alice')).toHaveLength(3)
  })

  test('answers another user’s post, naming its author on this server', async () => {
    const { addPost, deps, posts } = setup()
    const parent = addPost('bob', { visibility: 'unlisted' })
    const body = { in_reply_to_id: `bob.${parent.id}`, status: 'Yes' }
    const status = valueOf(await createStatus(deps, APP, body, 'k1'))
    expect(status.in_reply_to_id).toBe(`bob.${parent.id}`)
    expect(posts.get('alice')?.[0]).toMatchObject({ app_client_id: 'aur_app', kind: 'reply', message: 'Yes' })
    expect(deps.publishReply).toHaveBeenCalledWith(
      'alice',
      { actor_uri: `${ORIGIN}/users/bob`, handle: '@bob@aurboda.example', object_uri: uriOf('bob', parent) },
      { message: 'Yes', visibility: 'public' },
      expect.any(Function),
    )
    expect(deps.deliverText).not.toHaveBeenCalled()
  })

  test('a repeated reply answers the first one also when the answered post has gone', async () => {
    const { addPost, deps, posts } = setup()
    const parent = addPost('bob')
    const body = { in_reply_to_id: `bob.${parent.id}`, status: 'Yes' }
    const first = valueOf(await createStatus(deps, APP, body, 'k1'))
    posts.set('bob', [])
    expect(valueOf(await createStatus(deps, APP, body, 'k1'))).toEqual({ ...first, in_reply_to_id: null })
    expect(deps.publishReply).toHaveBeenCalledOnce()
  })

  test('refuses to answer what is not an open post of this server', async () => {
    const { addPost, deps, posts } = setup({ isDeletedUser: (user) => user === 'gone' })
    const ids = [
      `bob.${addPost('bob', { visibility: 'followers' }).id}`,
      `bob.${addPost('bob', { visibility: 'participants' }).id}`,
      `bob.${randomUUID()}`,
      `nobody.${randomUUID()}`,
      `gone.${randomUUID()}`,
      `r.alice.${randomUUID()}`,
      '123456',
    ]
    for (const in_reply_to_id of ids) {
      expect(codeOf(await createStatus(deps, APP, { in_reply_to_id, status: 'Hi' }, undefined))).toBe(422)
    }
    expect(posts.get('alice')).toEqual([])
  })

  test('says when the author’s server cannot be reached', async () => {
    const publishReply: PublishReply = async () => ({ error: 'Unreachable', ok: false, status: 502 })
    const { addPost, deps } = setup({ publishReply })
    const in_reply_to_id = `bob.${addPost('bob').id}`
    expect(await createStatus(deps, APP, { in_reply_to_id, status: 'Hi' }, undefined)).toEqual({
      code: 502,
      error: 'Unreachable',
      ok: false,
    })
  })
})

describe('editStatus and deleteStatus', () => {
  test('edit and delete a post the app made', async () => {
    const { addPost, deps } = setup()
    const post = addPost('alice', { app_client_id: 'aur_app' })
    const id = `alice.${post.id}`
    const edited = valueOf(await editStatus(deps, APP, id, 'New'))
    expect(edited).toMatchObject({ content: '<p>New</p>', edited_at: '2026-12-01T10:01:00.000Z', id })
    expect(valueOf(await deleteStatus(deps, APP, id))).toMatchObject({ content: '<p>A post</p>', id })
    expect(deps.removePost).toHaveBeenCalledWith('alice', post)
  })

  test('403 for the person’s own post the app did not make, 404 for anything else', async () => {
    const { addPost, deps } = setup()
    const cases: [string, number][] = [
      [`alice.${addPost('alice').id}`, 403],
      [`alice.${addPost('alice', { app_client_id: 'aur_other' }).id}`, 403],
      [`bob.${addPost('bob', { app_client_id: 'aur_app' }).id}`, 404],
      [`alice.${randomUUID()}`, 404],
      [`r.alice.${randomUUID()}`, 404],
      ['nonsense', 404],
    ]
    for (const [id, code] of cases) {
      expect(codeOf(await editStatus(deps, APP, id, 'New'))).toBe(code)
      expect(codeOf(await deleteStatus(deps, APP, id))).toBe(code)
    }
    expect(deps.editPost).not.toHaveBeenCalled()
    expect(deps.removePost).not.toHaveBeenCalled()
  })

  test('a post deleted meanwhile is a 404', async () => {
    const { addPost, deps } = setup({
      editPost: async () => ({ ok: false, refusal: { error: 'Feed post not found' }, status: 404 }),
      removePost: async () => false,
    })
    const id = `alice.${addPost('alice', { app_client_id: 'aur_app' }).id}`
    expect(codeOf(await editStatus(deps, APP, id, 'New'))).toBe(404)
    expect(codeOf(await deleteStatus(deps, APP, id))).toBe(404)
  })
})

describe('getStatus', () => {
  test('answers open text and reply posts, whoever made them', async () => {
    const { addPost, deps } = setup()
    for (const over of [{}, { visibility: 'unlisted' }, { kind: 'reply' }] as Partial<FeedPostRecord>[]) {
      const id = `alice.${addPost('alice', over).id}`
      expect(valueOf(await getStatus(deps, id)).id).toBe(id)
    }
  })

  test('names the answered status only while that one can be read', async () => {
    const { addPost, deps } = setup()
    const answering = (parent: FeedPostRecord) =>
      addPost('alice', { in_reply_to_uri: uriOf('bob', parent), kind: 'reply' })
    const open = addPost('bob')
    const cases = [
      [answering(open), `bob.${open.id}`],
      [answering(addPost('bob', { visibility: 'followers' })), null],
      [answering(addPost('bob', { kind: 'activity' })), null],
      [answering(feedPostRecord()), null],
      [addPost('alice', { in_reply_to_uri: 'https://mastodon.example/notes/1', kind: 'reply' }), null],
    ] as const
    for (const [reply, answered] of cases) {
      expect(valueOf(await getStatus(deps, `alice.${reply.id}`)).in_reply_to_id).toBe(answered)
    }
  })

  test('is a 404 for what is gone, hidden or no status', async () => {
    const { addPost, deps } = setup({ isDeletedUser: (user) => user === 'bob' })
    const ids = [
      'nonsense',
      `alice.${randomUUID()}`,
      `nobody.${randomUUID()}`,
      `bob.${addPost('bob').id}`,
      `alice.${addPost('alice', { visibility: 'followers' }).id}`,
      `alice.${addPost('alice', { kind: 'reply', visibility: 'participants' }).id}`,
      `alice.${addPost('alice', { kind: 'activity' }).id}`,
      `r.alice.${randomUUID()}`,
    ]
    for (const id of ids) {
      expect(await getStatus(deps, id)).toEqual({ code: 404, error: 'Record not found', ok: false })
      expect(codeOf(await getContext(deps, id))).toBe(404)
    }
  })

  test('throws a failed read instead of saying the post is gone', async () => {
    const { deps, store } = setup()
    const failing = {
      ...deps,
      store: { ...store, getPost: async () => Promise.reject(new Error('connection refused')) },
    }
    const id = `alice.${randomUUID()}`
    await expect(getStatus(failing, id)).rejects.toThrow('connection refused')
    await expect(getContext(failing, id)).rejects.toThrow('connection refused')
    await expect(createStatus(failing, APP, { in_reply_to_id: id, status: 'Hi' }, undefined)).rejects.toThrow(
      'connection refused',
    )
  })
})

describe('getContext', () => {
  const minute = (n: number) => new Date(Date.UTC(2026, 11, 1, 11, n))

  const contextOf = async (deps: StatusDeps, id: string) => valueOf(await getContext(deps, id))
  const summary = (statuses: MastodonStatus[]) => statuses.map((s) => [s.id, s.in_reply_to_id])

  test('lists the replies of this server and others in thread order, reading only the owner', async () => {
    const { addHeld, addPost, deps, reads } = setup()
    const root = addPost('alice')
    const rootUri = uriOf('alice', root)
    const remote = addHeld('alice', { in_reply_to_uri: rootUri, published_at: minute(1) })
    const later = addHeld('alice', { in_reply_to_uri: rootUri, published_at: minute(3) })
    const answer = addPost('alice', {
      created_at: minute(4),
      in_reply_to_uri: remote.object_uri,
      kind: 'reply',
    })
    const bobsId = randomUUID()
    addHeld('alice', {
      actor_uri: `${ORIGIN}/users/bob`,
      handle: '@bob@aurboda.example',
      in_reply_to_uri: uriOf('alice', answer),
      object_uri: `${ORIGIN}/users/bob/feed/${bobsId}`,
      published_at: minute(5),
    })
    reads.length = 0

    const { ancestors, descendants } = await contextOf(deps, `alice.${root.id}`)
    expect(ancestors).toEqual([])
    expect(summary(descendants)).toEqual([
      [`r.alice.${remote.id}`, `alice.${root.id}`],
      [`alice.${answer.id}`, `r.alice.${remote.id}`],
      [`bob.${bobsId}`, `alice.${answer.id}`],
      [`r.alice.${later.id}`, `alice.${root.id}`],
    ])
    expect(new Set(reads)).toEqual(new Set(['alice']))
  })

  test('leaves out a reply not everyone may read with everything under it, and one of unknown audience', async () => {
    const { addHeld, addPost, deps } = setup()
    const root = addPost('alice')
    const under = { in_reply_to_uri: uriOf('alice', root) }
    const hidden = addHeld('alice', { ...under, visibility: 'private' })
    addHeld('alice', { in_reply_to_uri: hidden.object_uri })
    addHeld('alice', { ...under, visibility: null })
    const own = addPost('alice', { ...under, kind: 'reply', visibility: 'followers' })
    addHeld('alice', { in_reply_to_uri: uriOf('alice', own) })
    const shown = addHeld('alice', { ...under, visibility: 'unlisted' })
    expect(summary((await contextOf(deps, `alice.${root.id}`)).descendants)).toEqual([
      [`r.alice.${shown.id}`, `alice.${root.id}`],
    ])
  })

  test('lists a post of the owner once, not again from a copy in the timeline, and survives a loop', async () => {
    const { addHeld, addPost, deps } = setup()
    const root = addPost('alice', { in_reply_to_uri: 'https://mastodon.example/notes/loop', kind: 'reply' })
    const own = addPost('alice', { in_reply_to_uri: uriOf('alice', root), kind: 'reply' })
    addHeld('alice', { in_reply_to_uri: uriOf('alice', root), object_uri: uriOf('alice', own) })
    const deleted = `${ORIGIN}/users/alice/feed/${randomUUID()}`
    addHeld('alice', { in_reply_to_uri: uriOf('alice', root), object_uri: deleted })
    addHeld('alice', { in_reply_to_uri: uriOf('alice', own), object_uri: uriOf('alice', root) })
    const { descendants } = await contextOf(deps, `alice.${root.id}`)
    expect(summary(descendants)).toEqual([[`alice.${own.id}`, `alice.${root.id}`]])
  })

  test('stops at the most replies and the most levels', async () => {
    const wide = setup()
    const root = wide.addPost('alice')
    const first = wide.addHeld('alice', { in_reply_to_uri: uriOf('alice', root), published_at: minute(0) })
    for (let i = 0; i < MAX_DESCENDANTS + 5; i++) {
      wide.addHeld('alice', { in_reply_to_uri: uriOf('alice', root), published_at: minute(1) })
    }
    const latest = wide.addHeld('alice', { in_reply_to_uri: uriOf('alice', root), published_at: minute(2) })
    wide.addHeld('alice', { in_reply_to_uri: first.object_uri })
    const kept = (await contextOf(wide.deps, `alice.${root.id}`)).descendants.map((status) => status.uri)
    expect(kept).toHaveLength(MAX_DESCENDANTS)
    expect(kept.at(-1)).toBe(latest.object_uri)
    expect(kept).not.toContain(first.object_uri)

    const deep = setup()
    const top = deep.addPost('alice')
    let in_reply_to_uri = uriOf('alice', top)
    for (let i = 0; i < MAX_DESCENDANT_LEVELS + 5; i++) {
      in_reply_to_uri = deep.addHeld('alice', { in_reply_to_uri }).object_uri
    }
    const { descendants } = await contextOf(deep.deps, `alice.${top.id}`)
    expect(descendants).toHaveLength(MAX_DESCENDANT_LEVELS)
  })

  test('ancestors are the open posts of this server above it, the topmost first', async () => {
    const { addPost, deps } = setup()
    const top = addPost('bob')
    const middle = addPost('alice', { in_reply_to_uri: uriOf('bob', top), kind: 'reply' })
    const below = addPost('alice', { in_reply_to_uri: uriOf('alice', middle), kind: 'reply' })
    expect(summary((await contextOf(deps, `alice.${below.id}`)).ancestors)).toEqual([
      [`bob.${top.id}`, null],
      [`alice.${middle.id}`, `bob.${top.id}`],
    ])
  })

  test('ancestors stop at a hidden, missing or remote post, and at the most levels', async () => {
    const { addPost, deps } = setup()
    const hidden = addPost('bob', { visibility: 'followers' })
    for (const in_reply_to_uri of [
      uriOf('bob', hidden),
      `${ORIGIN}/users/bob/feed/${randomUUID()}`,
      `${ORIGIN}/users/nobody/feed/${randomUUID()}`,
      'https://mastodon.example/notes/1',
    ]) {
      const post = addPost('alice', { in_reply_to_uri, kind: 'reply' })
      expect((await contextOf(deps, `alice.${post.id}`)).ancestors).toEqual([])
    }
    let last = addPost('alice')
    for (let i = 0; i < MAX_ANCESTORS + 5; i++) {
      last = addPost('alice', { in_reply_to_uri: uriOf('alice', last), kind: 'reply' })
    }
    expect((await contextOf(deps, `alice.${last.id}`)).ancestors).toHaveLength(MAX_ANCESTORS)
  })
})
