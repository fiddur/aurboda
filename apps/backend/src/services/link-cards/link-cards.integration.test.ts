/**
 * Cards from a stored post to every listing that shows it, against real databases, with the page
 * fetch injected.
 */
import type { TimelineEntry } from '@aurboda/api-spec'

import { Note } from '@fedify/fedify/vocab'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import type { TimelineEntryInput } from '../../db/index.ts'
import type { GuardedFetch } from '../guarded-fetch.ts'

import { createReplyPost, createTextPost, getFeedPostById, upsertTimelineEntry } from '../../db/index.ts'
import {
  cleanTestDb,
  getTestDbClient,
  getTestUser,
  startTestDb,
  stopTestDb,
} from '../../test/db-test-helper.ts'
import { ingestNoteForRecipient } from '../activitypub/federation.ts'
import { dateToTemporalInstant } from '../activitypub/temporal-interop.ts'
import { CREATE_LINK_CARDS_TABLE, createLinkCardsApi } from '../central-link-cards.ts'
import { editFeedPost } from '../feed-post-edit.ts'
import { entryWithReactions } from '../feed-reactions.ts'
import { getFeedPage } from '../feed.ts'
import { defaultPeopleDeps } from '../people.ts'
import { createTextPostFor } from '../text-posts.ts'
import { listOwnPostReplies } from '../timeline-replies.ts'
import { getTimelinePage } from '../timeline.ts'
import { fetchLinkCard } from './fetch-card.ts'
import { configureLinkCards, createLinkCards } from './index.ts'

const CONTAINER_TIMEOUT = 120_000
const ORIGIN = 'https://aurboda.example'
const ALICE = 'https://peer.example/users/alice'
const CAKE = 'https://site.example/cake'
const PIE = 'https://site.example/pie'
const link = (href: string) => `<p>Look <a href="${href}">${href}</a></p>`

const cardOf = (url: string) => ({
  description: null,
  image_height: null,
  image_url: `${url}.jpg`,
  image_width: null,
  site_name: 'Bakery',
  title: `Page ${url}`,
  url,
})

const author = {
  actor_uri: ALICE,
  avatar_url: null,
  display_name: 'Alice',
  handle: '@alice@peer.example',
}

const entry = (over: Partial<TimelineEntryInput> = {}): TimelineEntryInput => ({
  ...author,
  content: link(CAKE),
  object_uri: 'https://peer.example/notes/1',
  published_at: new Date('2026-12-01T10:00:00Z'),
  ...over,
})

describe('link cards on stored posts (integration)', () => {
  const store = createLinkCardsApi(async () => getTestDbClient())
  const fetchPage = vi.fn<GuardedFetch>()

  beforeAll(async () => {
    await startTestDb()
    await getTestDbClient().query(CREATE_LINK_CARDS_TABLE)
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
    await getTestDbClient().query('TRUNCATE TABLE link_cards')
    fetchPage.mockReset()
    fetchPage.mockImplementation(
      async (url) =>
        new Response(
          `<title>Page ${String(url)}</title><meta property="og:site_name" content="Bakery">` +
            `<meta property="og:image" content="${String(url)}.jpg">`,
          { headers: { 'content-type': 'text/html' } },
        ),
    )
    configureLinkCards(
      createLinkCards({ fetchCard: (url) => fetchLinkCard(url, { fetch: fetchPage }), store }),
    )
  })

  afterEach(() => configureLinkCards(null))

  const stored = (url: string) =>
    vi.waitFor(async () => expect((await store.getLinkCards([url]))[0]?.status).toBe('card'))
  const save = (url: string) => store.saveLinkCard({ ...cardOf(url), fetched_at: new Date(), status: 'card' })

  test('a received post is read once and listed with its card', async () => {
    const user = getTestUser()
    const note = new Note({
      attribution: new URL(ALICE),
      content: link(CAKE),
      id: new URL('https://peer.example/notes/1'),
      published: dateToTemporalInstant(new Date('2026-12-01T10:00:00Z')),
    })
    expect(await ingestNoteForRecipient(user, note, author, async () => null, ORIGIN)).toBe(true)
    await stored(CAKE)
    const { entries } = await getTimelinePage(user, 10)
    expect(entries[0].card).toEqual(cardOf(CAKE))
    expect(fetchPage).toHaveBeenCalledOnce()
  })

  test('a post from before cards gets one after it was shown', async () => {
    const user = getTestUser()
    await upsertTimelineEntry(user, entry())
    expect((await getTimelinePage(user, 10)).entries[0]).not.toHaveProperty('card')
    await stored(CAKE)
    expect((await getTimelinePage(user, 10)).entries[0].card).toEqual(cardOf(CAKE))
  })

  test('the entry of a like, a person’s posts and the replies to an own post carry it too', async () => {
    const user = getTestUser()
    await save(CAKE)
    const own = await createTextPost(user, { message: 'Hi', tags: [], visibility: 'public' })
    const record = await upsertTimelineEntry(
      user,
      entry({ in_reply_to_uri: `${ORIGIN}/users/${user}/feed/${own.id}` }),
    )
    const lists: TimelineEntry[][] = [
      [await entryWithReactions(user, ORIGIN, record)],
      await defaultPeopleDeps().listPosts(user, ALICE, 10),
      await listOwnPostReplies(user, ORIGIN, own.id),
    ]
    for (const list of lists) expect(list.map((item) => item.card)).toEqual([cardOf(CAKE)])
  })

  test('own text posts and replies are read when made and edited, and listed with their card', async () => {
    const user = getTestUser()
    const text = await createTextPostFor(undefined, user, { message: `Look ${CAKE}`, visibility: 'public' })
    await stored(CAKE)
    await createReplyPost(user, {
      in_reply_to_actor_uri: ALICE,
      in_reply_to_handle: '@alice@peer.example',
      in_reply_to_uri: 'https://peer.example/notes/1',
      message: `See ${CAKE}`,
      tags: [],
      visibility: 'public',
    })
    const cards = async () =>
      (await getFeedPage(user, 10, undefined, { origin: ORIGIN })).posts.map((p) => p.card)
    expect(await cards()).toEqual([cardOf(CAKE), cardOf(CAKE)])

    const existing = await getFeedPostById(user, text.id)
    await editFeedPost({}, user, existing!, { message: `Rather ${PIE}` })
    await stored(PIE)
    expect(await cards()).toEqual([cardOf(CAKE), cardOf(PIE)])
  })

  test('a store that fails leaves the listings whole, without cards', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const user = getTestUser()
    await upsertTimelineEntry(user, entry())
    await createTextPost(user, { message: `Look ${CAKE}`, tags: [], visibility: 'public' })
    const down = async () => Promise.reject(new Error('down'))
    configureLinkCards(
      createLinkCards({
        fetchCard: async () => ({ status: 'none' }),
        store: { getLinkCards: down, saveLinkCard: down },
      }),
    )
    const { entries } = await getTimelinePage(user, 10)
    expect(entries.map((item) => [item.content, item.card])).toEqual([[link(CAKE), undefined]])
    const { posts } = await getFeedPage(user, 10, undefined)
    expect(posts.map((item) => [item.message, item.card])).toEqual([[`Look ${CAKE}`, undefined]])
    warn.mockRestore()
  })
})
