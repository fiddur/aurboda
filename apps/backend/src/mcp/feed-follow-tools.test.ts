import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { FeedToolsOptions } from './feed-tools.ts'
import type { McpServer } from './helpers.ts'

const db = vi.hoisted(() => ({ updateFeedFollowingNotify: vi.fn() }))
const setFollowedTagNotify = vi.hoisted(() => vi.fn())

vi.mock('../db/index.ts', async (importOriginal) => ({ ...(await importOriginal<object>()), ...db }))
vi.mock('../services/following.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  setFollowedTagNotify,
}))

const { registerFeedTools } = await import('./feed-tools.ts')

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427'

const account = {
  accepted: true,
  actor_uri: 'https://social.test/users/bob',
  avatar_url: null,
  created_at: new Date('2026-12-01T10:00:00Z'),
  display_name: 'Bob',
  handle: '@bob@social.test',
  id: ID,
  notify_on_post: true,
  tag: null,
}
const hashtag = { ...account, actor_uri: 'https://tags.pub/user/running', tag: 'running' }

const follows = {
  follow: vi.fn(),
  followTag: vi.fn(),
  unfollow: vi.fn(),
  unfollowTag: vi.fn(),
}
const reactions = { boost: vi.fn(), like: vi.fn(), reply: vi.fn(), unboost: vi.fn(), unlike: vi.fn() }

const setup = (options: FeedToolsOptions = { followActions: follows, reactionActions: reactions }) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, handler),
  } as unknown as McpServer
  registerFeedTools(server, 'alice', options)
  return async (name: string, params: Record<string, unknown> = {}) => {
    const { content, isError } = await tools.get(name)!(params)
    return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text)
  }
}

const called = (mocks: Record<string, ReturnType<typeof vi.fn>>) =>
  Object.entries(mocks)
    .filter(([, mock]) => mock.mock.calls.length > 0)
    .map(([name]) => name)

beforeEach(() => vi.resetAllMocks())

describe('set_post_reaction', () => {
  test.each([
    ['like', true, 'like'],
    ['like', false, 'unlike'],
    ['boost', true, 'boost'],
    ['boost', false, 'unboost'],
  ] as const)('%s, on %s, is %s alone', async (reaction, on, action) => {
    const entry = { boosted: reaction === 'boost' && on, id: ID, liked: reaction === 'like' && on }
    reactions[action].mockResolvedValue({ entry, ok: true })
    expect(await setup()('set_post_reaction', { id: ID, on, reaction })).toEqual(entry)
    expect(reactions[action]).toHaveBeenCalledWith('alice', ID)
    expect(called(reactions)).toEqual([action])
  })

  test('reports why it could not, and that a server without federation cannot', async () => {
    reactions.like.mockResolvedValue({ error: 'Timeline entry not found', ok: false, status: 404 })
    const like = { id: ID, on: true, reaction: 'like' }
    expect(await setup()('set_post_reaction', like)).toEqual({ error: 'Timeline entry not found' })
    expect(await setup({})('set_post_reaction', like)).toEqual({ error: 'Reactions are not available' })
  })
})

describe('follow_account', () => {
  test('follows the account of a handle', async () => {
    follows.follow.mockResolvedValue({ ok: true, record: account })
    expect(await setup()('follow_account', { handle: '@bob@social.test' })).toMatchObject({
      actor_uri: account.actor_uri,
      id: ID,
    })
    expect(follows.follow).toHaveBeenCalledWith('alice', '@bob@social.test')
    expect(called(follows)).toEqual(['follow'])
  })

  test('follows a hashtag', async () => {
    follows.followTag.mockResolvedValue({ ok: true, record: hashtag })
    expect(await setup()('follow_account', { tag: '#running' })).toMatchObject({ id: ID, tag: 'running' })
    expect(follows.followTag).toHaveBeenCalledWith('alice', '#running')
    expect(called(follows)).toEqual(['followTag'])
  })

  test('reports why it could not', async () => {
    follows.follow.mockResolvedValue({ error: 'No such account', ok: false, status: 404 })
    expect(await setup()('follow_account', { handle: 'x@y' })).toEqual({ error: 'No such account' })
    expect(await setup({})('follow_account', { tag: 'x' })).toEqual({ error: 'Following is not available' })
  })
})

describe('unfollow_account', () => {
  test('unfollows an account by the follow id', async () => {
    follows.unfollow.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect(await setup()('unfollow_account', { id: ID })).toEqual({ id: ID, unfollowed: true })
    expect(await setup()('unfollow_account', { id: ID })).toEqual({ error: 'Not following that actor' })
    expect(follows.unfollow).toHaveBeenCalledWith('alice', ID)
    expect(called(follows)).toEqual(['unfollow'])
  })

  test('unfollows a hashtag', async () => {
    follows.unfollowTag.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect(await setup()('unfollow_account', { tag: 'running' })).toEqual({
      tag: 'running',
      unfollowed: true,
    })
    expect(await setup()('unfollow_account', { tag: 'running' })).toEqual({
      error: 'Not following that tag',
    })
    expect(follows.unfollowTag).toHaveBeenCalledWith('alice', 'running')
    expect(called(follows)).toEqual(['unfollowTag'])
  })
})

describe('set_follow_notify', () => {
  test('sets the bell of an account', async () => {
    db.updateFeedFollowingNotify.mockResolvedValueOnce({ ...account, notify_on_post: false })
    const off = { id: ID, notify_on_post: false }
    expect(await setup()('set_follow_notify', off)).toMatchObject({ id: ID, notify_on_post: false })
    expect(db.updateFeedFollowingNotify).toHaveBeenCalledWith('alice', ID, false)
    expect(setFollowedTagNotify).not.toHaveBeenCalled()
    expect(await setup()('set_follow_notify', off)).toEqual({ error: 'Not following that actor' })
  })

  test('sets the bell of a hashtag', async () => {
    setFollowedTagNotify.mockResolvedValueOnce(hashtag)
    const on = { notify_on_post: true, tag: '#running' }
    expect(await setup()('set_follow_notify', on)).toMatchObject({ notify_on_post: true, tag: 'running' })
    expect(setFollowedTagNotify).toHaveBeenCalledWith('alice', '#running', true)
    expect(db.updateFeedFollowingNotify).not.toHaveBeenCalled()
    expect(await setup()('set_follow_notify', on)).toEqual({ error: 'Not following that tag' })
  })
})

describe('none or both of the two is refused, and changes nothing', () => {
  test.each([
    ['follow_account', {}, 'handle'],
    ['follow_account', { handle: '@bob@social.test', tag: 'running' }, 'handle'],
    ['unfollow_account', {}, 'id'],
    ['unfollow_account', { id: ID, tag: 'running' }, 'id'],
    ['set_follow_notify', { notify_on_post: false }, 'id'],
    ['set_follow_notify', { id: ID, notify_on_post: false, tag: 'running' }, 'id'],
  ])('%s with %j', async (name, params, other) => {
    expect(await setup()(name, params)).toEqual({ error: `Give exactly one of ${other} and tag.` })
    expect(called({ ...db, ...follows, setFollowedTagNotify })).toEqual([])
  })
})
