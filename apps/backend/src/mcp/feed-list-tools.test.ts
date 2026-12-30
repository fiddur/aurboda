import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { FeedToolsOptions } from './feed-tools.ts'
import type { McpServer } from './helpers.ts'

const db = vi.hoisted(() => ({
  getArticleDraft: vi.fn(),
  getFeedPostById: vi.fn(),
  getTimelineEntryById: vi.fn(),
  listArticleDrafts: vi.fn(),
  listFeedFollowedTags: vi.fn(),
  listFeedFollowers: vi.fn(),
  listFeedFollowing: vi.fn(),
}))

const services = vi.hoisted(() => ({
  articleWarningsField: vi.fn(),
  getFeedPage: vi.fn(),
  getThreadSnapshot: vi.fn(),
  getTimelinePage: vi.fn(),
  listOwnPostReplies: vi.fn(),
}))

vi.mock('../db/index.ts', async (importOriginal) => ({ ...(await importOriginal<object>()), ...db }))
vi.mock('../services/settings.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSettings: vi.fn(async () => null),
}))
vi.mock('../services/article.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  articleWarningsField: services.articleWarningsField,
}))
vi.mock('../services/feed.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getFeedPage: services.getFeedPage,
}))
vi.mock('../services/timeline.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getTimelinePage: services.getTimelinePage,
  reactionTarget: (entry: unknown) => ({ target: entry }),
}))
vi.mock('../services/timeline-replies.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getThreadSnapshot: services.getThreadSnapshot,
  listOwnPostReplies: services.listOwnPostReplies,
}))
vi.mock('../services/article-drafts.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  serializeArticleDraft: ({ id }: { id: string }) => ({ id }),
}))
vi.mock('../services/followers.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  serializeFollower: ({ id }: { id: string }) => ({ follower: id }),
}))
vi.mock('../services/following.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  serializeFollowedTag: ({ id, tag }: { id: string; tag: string | null }) => tag && { id, tag },
  serializeFollowing: ({ id }: { id: string }) => ({ following: id }),
}))

const { registerFeedTools } = await import('./feed-tools.ts')

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427'
const WEB_HOST = 'https://aurboda.test'

const setup = (options: FeedToolsOptions = {}) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, handler),
  } as unknown as McpServer
  registerFeedTools(server, 'alice', { webHost: WEB_HOST, ...options })
  return async (name: string, params: Record<string, unknown> = {}) => {
    const { content, isError } = await tools.get(name)!(params)
    return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text)
  }
}

beforeEach(() => vi.resetAllMocks())

describe('list_posts', () => {
  const person = vi.fn()
  const publicPage = vi.fn()
  const retroEnrichTimeline = vi.fn()
  const all = () =>
    setup({ listPersonPosts: person, publicTagActions: { page: publicPage }, retroEnrichTimeline })

  test('mine pages through your own feed, 20 at a time by default', async () => {
    const page = { next_cursor: null, posts: [{ id: ID }] }
    services.getFeedPage.mockResolvedValue(page)
    expect(await all()('list_posts', { feed: 'mine' })).toEqual(page)
    expect(services.getFeedPage).toHaveBeenLastCalledWith(
      'alice',
      20,
      undefined,
      expect.objectContaining({ origin: WEB_HOST }),
    )
    await all()('list_posts', { cursor: 'c', feed: 'mine', limit: 50 })
    expect(services.getFeedPage).toHaveBeenLastCalledWith('alice', 50, 'c', expect.anything())
  })

  test('timeline pages through the home timeline, by a normalised tag', async () => {
    const page = { entries: [], next_cursor: null }
    services.getTimelinePage.mockResolvedValue(page)
    expect(await all()('list_posts', { cursor: 'c', feed: 'timeline', tag: '#Running' })).toEqual(page)
    expect(services.getTimelinePage).toHaveBeenCalledWith('alice', 20, 'c', {
      origin: WEB_HOST,
      tag: 'running',
    })
    expect(retroEnrichTimeline).toHaveBeenCalledWith('alice')
  })

  test('public_tag lists a configured tag’s page, passing the cursor on', async () => {
    const page = { next_cursor: null, posts: [], retention_days: 30, success: true, tag: 'aurboda' }
    publicPage.mockResolvedValue({ ok: true, page })
    expect(await all()('list_posts', { cursor: 'abc', feed: 'public_tag', tag: 'aurboda' })).toEqual(page)
    expect(publicPage).toHaveBeenCalledWith('aurboda', 'abc')
  })

  test('public_tag reports a tag without a page, and every tag without the dependency', async () => {
    publicPage.mockResolvedValue({ ok: false })
    const error = 'No public page for #running'
    expect(await all()('list_posts', { feed: 'public_tag', tag: 'running' })).toEqual({ error })
    expect(await setup()('list_posts', { feed: 'public_tag', tag: 'running' })).toEqual({ error })
  })

  test('person lists the posts of one person, or says why it cannot', async () => {
    person.mockResolvedValueOnce({ ok: true, value: [{ id: ID }] })
    expect(await all()('list_posts', { feed: 'person', limit: 5, person_id: 'p1' })).toEqual({
      entries: [{ id: ID }],
      success: true,
    })
    expect(person).toHaveBeenCalledWith('alice', 'p1', 5)

    person.mockResolvedValueOnce({ error: 'This person has no fediverse handle', ok: false, status: 404 })
    expect(await all()('list_posts', { feed: 'person', person_id: 'p1' })).toEqual({
      error: 'This person has no fediverse handle',
    })
    expect(await setup()('list_posts', { feed: 'person', person_id: 'p1' })).toHaveProperty('error')
  })

  test.each([
    [{ feed: 'mine', person_id: 'p1', tag: 'run' }, 'feed "mine" does not take person_id or tag.'],
    [{ feed: 'timeline', person_id: 'p1' }, 'feed "timeline" does not take person_id.'],
    [{ feed: 'public_tag', limit: 5, tag: 'run' }, 'feed "public_tag" does not take limit.'],
    [{ feed: 'public_tag' }, 'feed "public_tag" needs tag.'],
    [{ cursor: 'c', feed: 'person', person_id: 'p1' }, 'feed "person" does not take cursor.'],
    [{ feed: 'person' }, 'feed "person" needs person_id.'],
  ])('refuses %j before it reads anything', async (params, error) => {
    expect(await all()('list_posts', params)).toEqual({ error })
    for (const read of [services.getFeedPage, services.getTimelinePage, person, publicPage]) {
      expect(read).not.toHaveBeenCalled()
    }
  })
})

describe('get_post_replies', () => {
  test('answers the comments held under your own post', async () => {
    db.getFeedPostById.mockResolvedValue({ id: ID })
    services.listOwnPostReplies.mockResolvedValue([{ id: 'reply' }])
    expect(await setup()('get_post_replies', { id: ID })).toEqual([{ id: 'reply' }])
    expect(db.getFeedPostById).toHaveBeenCalledWith('alice', ID)
    expect(services.listOwnPostReplies).toHaveBeenCalledWith('alice', WEB_HOST, ID, 100)
    expect(db.getTimelineEntryById).not.toHaveBeenCalled()
  })

  test('answers the thread of a timeline entry from its origin server', async () => {
    const snapshot = { fetched: true, partial: false, replies: [] }
    db.getFeedPostById.mockResolvedValue(null)
    db.getTimelineEntryById.mockResolvedValue({ id: ID })
    services.getThreadSnapshot.mockResolvedValueOnce(snapshot)
    expect(await setup()('get_post_replies', { id: ID })).toEqual(snapshot)
    expect(services.getThreadSnapshot).toHaveBeenCalledWith('alice', WEB_HOST, { target: { id: ID } })

    services.getThreadSnapshot.mockRejectedValueOnce(new Error('unreachable'))
    expect(await setup()('get_post_replies', { id: ID })).toEqual({
      fetched: false,
      partial: true,
      replies: [],
    })
  })

  test('is an error for an id that is neither, and without a web host', async () => {
    db.getFeedPostById.mockResolvedValue(null)
    db.getTimelineEntryById.mockResolvedValue(null)
    expect(await setup()('get_post_replies', { id: ID })).toEqual({
      error: 'No feed post of yours and no timeline entry has this ID',
    })
    expect(await setup({ webHost: undefined })('get_post_replies', { id: ID })).toEqual({
      error: 'Replies are not available',
    })
  })
})

describe('list_follows', () => {
  test('lists each kind from its own table', async () => {
    db.listFeedFollowing.mockResolvedValue([{ id: 'a' }])
    db.listFeedFollowedTags.mockResolvedValue([
      { id: 'b', tag: 'running' },
      { id: 'c', tag: null },
    ])
    const call = setup()
    expect(await call('list_follows', { kind: 'following' })).toEqual([{ following: 'a' }])
    expect(await call('list_follows', { kind: 'tags' })).toEqual([{ id: 'b', tag: 'running' }])
    expect(db.listFeedFollowers).not.toHaveBeenCalled()
  })

  test.each([
    [undefined, {}],
    ['all', {}],
    ['pending', { accepted: false }],
    ['accepted', { accepted: true }],
  ])('lists the followers of status %s', async (status, filter) => {
    db.listFeedFollowers.mockResolvedValue([{ id: 'a' }])
    expect(await setup()('list_follows', { kind: 'followers', status })).toEqual([{ follower: 'a' }])
    expect(db.listFeedFollowers).toHaveBeenCalledWith('alice', filter)
  })

  test.each(['following', 'tags'])('refuses a status for kind %s', async (kind) => {
    expect(await setup()('list_follows', { kind, status: 'pending' })).toEqual({
      error: `kind "${kind}" does not take status.`,
    })
    expect(db.listFeedFollowing).not.toHaveBeenCalled()
    expect(db.listFeedFollowedTags).not.toHaveBeenCalled()
  })
})

describe('list_article_drafts', () => {
  test('lists them all, or answers one with its warnings', async () => {
    const draft = { article: { blocks: ['block'] }, id: ID }
    db.listArticleDrafts.mockResolvedValue([draft])
    db.getArticleDraft.mockResolvedValueOnce(draft).mockResolvedValueOnce(null)
    services.articleWarningsField.mockResolvedValue({ warnings: ['names a person'] })
    const call = setup()

    expect(await call('list_article_drafts')).toEqual({ drafts: [{ id: ID }] })
    expect(services.articleWarningsField).not.toHaveBeenCalled()
    expect(await call('list_article_drafts', { id: ID })).toEqual({ id: ID, warnings: ['names a person'] })
    expect(services.articleWarningsField).toHaveBeenCalledWith('alice', ['block'])
    expect(await call('list_article_drafts', { id: ID })).toEqual({ error: 'Draft not found' })
  })
})
