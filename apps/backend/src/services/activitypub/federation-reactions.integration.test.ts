import { Announce, Create, Like, Note, Person, Undo, Update } from '@fedify/fedify/vocab'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

/**
 * Inbox behaviour for likes ⭐ and boosts 🔄, against a real per-user database.
 *
 * The listeners are exercised through the exported `handleInbound*` entry points
 * the `.on(...)` registrations delegate to, with a real Fedify context wearing a
 * `recipient` (an inbox delivery is signature-verified before the listener runs,
 * so forging a signed request here would test Fedify, not us). Every activity
 * embeds its objects inline, the way Mastodon delivers them, so nothing is
 * fetched over the network.
 */
import { insertActivity } from '../../db/activities/index.ts'
import {
  markFeedFollowingAccepted,
  updateFeedFollowedTagNotify,
  upsertFeedFollowing,
} from '../../db/feed-following.ts'
import { listFeedPostReactions } from '../../db/feed-reactions.ts'
import { createFeedPost } from '../../db/feed.ts'
import { _setDbForUser } from '../../db/index.ts'
import { listNotifications } from '../../db/notifications.ts'
import { createRolePool, type UserDb } from '../../db/pool.ts'
import { deleteTimelineEntriesByActor, listTimelineEntries, upsertTimelineEntry } from '../../db/timeline.ts'
import {
  cleanTestDb,
  createTestDatabase,
  getTestUser,
  startTestDb,
  stopTestDb,
  type TestDatabase,
} from '../../test/db-test-helper.ts'
import { actorDocument, inboxContext, type StubDocuments } from '../../test/inbox-context.ts'
import { createFediverseResolver } from '../feed-resolve.ts'
import { type DeliverableArticle, deliverFeedArticleUpdate, type FeedDeliveryDeps } from './deliver.ts'
import {
  createFeedFederation,
  handleInboundAnnounce,
  handleInboundCreate,
  handleInboundLike,
  handleInboundUndo,
  handleInboundUpdate,
} from './federation.ts'
import { INSTANCE_ACTOR_ID } from './instance-actor.ts'
import { createLocalBoostCardHolders } from './local-card-holders.ts'
import { dateToTemporalInstant } from './temporal-interop.ts'

const CONTAINER_TIMEOUT = 120_000
const ORIGIN = 'https://aurboda.example'
const ALICE = 'https://mastodon.example/users/alice'
const CAROL = 'https://third.example/users/carol'

const fed = createFeedFederation(ORIGIN, `${ORIGIN}/api`)

/** This suite's inbox context: the shared helper, defaulting to the fediverse below. */
const inboxCtx = (user: string, docs: StubDocuments = fediverse()) => inboxContext(fed, ORIGIN, user, docs)

/**
 * Alice INLINED in an activity. Nothing may be read off this: the code fetches
 * her actor document from her id instead (see `actorDocument`), so an inlined actor
 * is only ever the `actorId` carrier.
 */
const alicePerson = () =>
  new Person({
    id: new URL(ALICE),
    inbox: new URL(`${ALICE}/inbox`),
    name: 'Alice',
    preferredUsername: 'alice',
  })

const ownPost = async (user: string) => {
  const activityId = await insertActivity(user, {
    activity_type: 'exercise',
    end_time: new Date('2026-07-01T07:11:00Z'),
    source: 'garmin',
    start_time: new Date('2026-07-01T06:30:00Z'),
    title: 'Morning run',
  })
  return createFeedPost(user, {
    activity_id: activityId,
    include_chart: false,
    include_map: false,
    included_metrics: ['duration'],
    series_metrics: [],
    visibility: 'public',
  })
}

const CAROL_NOTE = 'https://third.example/notes/1'

/**
 * The fediverse as this test knows it: Carol's actor and her Note, served as
 * JSON-LD the way a real dereference would return them (Mastodon boosts carry a
 * bare object URI, so this is the path production actually takes).
 */
const fediverse = (noteOverrides: Record<string, unknown> | null = {}) => ({
  [ALICE]: actorDocument(ALICE, 'alice', 'Alice'),
  [CAROL]: actorDocument(CAROL, 'carol', 'Carol'),
  // `null` means "nothing lives at that id" — the loader then 404s it.
  ...(noteOverrides === null
    ? {}
    : {
        [CAROL_NOTE]: {
          '@context': 'https://www.w3.org/ns/activitystreams',
          attributedTo: CAROL,
          content: '<p>Carol’s post</p>',
          id: CAROL_NOTE,
          published: '2026-07-01T08:00:00Z',
          type: 'Note',
          url: 'https://third.example/@carol/1',
          ...noteOverrides,
        },
      }),
})

/** An `Announce` of Carol's Note by `alice`, addressed by bare URI like Mastodon. */
const boostOfCarol = (announceUri: string, published = '2026-07-01T11:00:00Z') =>
  new Announce({
    actor: alicePerson(),
    id: new URL(announceUri),
    object: new URL(CAROL_NOTE),
    published: dateToTemporalInstant(new Date(published)),
  })

const acceptFollow = async (user: string, actorUri: string, handle: string) => {
  await upsertFeedFollowing(user, {
    actor_uri: actorUri,
    display_name: handle.split('@')[1],
    handle,
    inbox_uri: `${actorUri}/inbox`,
  })
  await markFeedFollowingAccepted(user, actorUri)
}

describe('Inbound likes and boosts', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('a Like of our own post is recorded with the sender’s presentation', async () => {
    const user = getTestUser()
    const post = await ownPost(user)
    await handleInboundLike(
      inboxCtx(user),
      new Like({
        actor: alicePerson(),
        id: new URL(`${ALICE}#likes/1`),
        object: new URL(`${ORIGIN}/users/${user}/feed/${post.id}`),
      }),
    )
    const rows = await listFeedPostReactions(user, post.id, 100)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      actor_uri: ALICE,
      handle: '@alice@mastodon.example',
      kind: 'like',
    })
  })

  test('a Like of somebody ELSE’s post (or a non-post URL) is ignored', async () => {
    const user = getTestUser()
    const post = await ownPost(user)
    await handleInboundLike(
      inboxCtx(user),
      new Like({
        actor: alicePerson(),
        id: new URL(`${ALICE}#likes/2`),
        // Same host, but another user's post — must never touch our records.
        object: new URL(`${ORIGIN}/users/someoneelse/feed/${post.id}`),
      }),
    )
    expect(await listFeedPostReactions(user, post.id, 100)).toHaveLength(0)
  })

  test('Undo{Like} removes the reaction, and only the undoing actor’s own', async () => {
    const user = getTestUser()
    const post = await ownPost(user)
    const objectUri = new URL(`${ORIGIN}/users/${user}/feed/${post.id}`)
    const like = new Like({ actor: alicePerson(), id: new URL(`${ALICE}#likes/1`), object: objectUri })
    await handleInboundLike(inboxCtx(user), like)

    // A stranger's Undo naming the same Like must not evict Alice's reaction.
    await handleInboundUndo(
      inboxCtx(user),
      new Undo({ actor: new URL('https://evil.example/users/mallory'), object: like }),
    )
    expect(await listFeedPostReactions(user, post.id, 100)).toHaveLength(1)

    await handleInboundUndo(inboxCtx(user), new Undo({ actor: new URL(ALICE), object: like }))
    expect(await listFeedPostReactions(user, post.id, 100)).toHaveLength(0)
  })

  test('an Announce of OUR post is recorded as a boost reaction, not a timeline entry', async () => {
    const user = getTestUser()
    const post = await ownPost(user)
    await handleInboundAnnounce(
      inboxCtx(user),
      new Announce({
        actor: alicePerson(),
        id: new URL(`${ALICE}/statuses/7/activity`),
        object: new URL(`${ORIGIN}/users/${user}/feed/${post.id}`),
      }),
      ORIGIN,
    )
    const rows = await listFeedPostReactions(user, post.id, 100)
    expect(rows.map((r) => r.kind)).toEqual(['announce'])
    // Our own post must never land in our own home timeline.
    expect(await listTimelineEntries(user, 10)).toHaveLength(0)
  })

  test('an accepted followee’s Announce of a third party’s Note becomes a boost card', async () => {
    const user = getTestUser()
    await acceptFollow(user, ALICE, '@alice@mastodon.example')
    const announceUri = `${ALICE}/statuses/9/activity`

    await handleInboundAnnounce(inboxCtx(user, fediverse()), boostOfCarol(announceUri), ORIGIN)

    const entries = await listTimelineEntries(user, 10)
    expect(entries).toHaveLength(1)
    // Keyed on the Announce; the card describes Carol's post, boosted by Alice.
    expect(entries[0].object_uri).toBe(announceUri)
    expect(entries[0].boost_of_uri).toBe('https://third.example/notes/1')
    expect(entries[0].actor_uri).toBe(CAROL)
    expect(entries[0].boosted_by_actor_uri).toBe(ALICE)
    expect(entries[0].boosted_by_handle).toBe('@alice@mastodon.example')
    // The byline comes from Carol's own actor document, fetched from her id.
    expect(entries[0].handle).toBe('@carol@third.example')
    expect(entries[0].display_name).toBe('Carol')
    // Sorted at boost time, like Mastodon.
    expect(entries[0].published_at.toISOString()).toBe('2026-07-01T11:00:00.000Z')
  })

  test('a boost card stores the Note’s hashtags, plus the followed tag when the booster is a tag actor', async () => {
    const user = getTestUser()
    await upsertFeedFollowing(user, {
      actor_uri: ALICE,
      handle: '@alice@mastodon.example',
      inbox_uri: `${ALICE}/inbox`,
      tag: 'running',
    })
    await markFeedFollowingAccepted(user, ALICE)
    // Mastodon maps `Hashtag` in its @context; the bare AS2 context does not define it.
    const docs = fediverse({
      '@context': ['https://www.w3.org/ns/activitystreams', { Hashtag: 'as:Hashtag' }],
      tag: [
        { href: 'https://third.example/tags/cycling', name: '#Cycling', type: 'Hashtag' },
        { href: 'https://third.example/tags/running', name: '#RUNNING', type: 'Hashtag' },
      ],
    })

    await handleInboundAnnounce(inboxCtx(user, docs), boostOfCarol(`${ALICE}/statuses/9/activity`), ORIGIN)

    const entries = await listTimelineEntries(user, 10)
    expect(entries.map((e) => e.tags)).toEqual([['running', 'cycling']])
    expect(await listTimelineEntries(user, 10, undefined, undefined, 'cycling')).toHaveLength(1)
  })

  describe('central notifications', () => {
    const notificationsOf = async (user: string) =>
      (await listNotifications(user, { limit: 50 })).map(({ link, title, type }) => ({ link, title, type }))

    test('a Like of my post raises one like linking to it; a redelivery or an Undo leaves it at one', async () => {
      const user = getTestUser()
      const post = await ownPost(user)
      const like = new Like({
        actor: alicePerson(),
        id: new URL(`${ALICE}#likes/1`),
        object: new URL(`${ORIGIN}/users/${user}/feed/${post.id}`),
      })
      await handleInboundLike(inboxCtx(user), like)
      await handleInboundLike(inboxCtx(user), like)
      await handleInboundUndo(inboxCtx(user), new Undo({ actor: new URL(ALICE), object: like }))
      expect(await notificationsOf(user)).toEqual([
        { link: `/u/${user}/posts/${post.id}`, title: 'Alice liked your post', type: 'feed_like' },
      ])
    })

    test('an Announce of my post raises one boost', async () => {
      const user = getTestUser()
      const post = await ownPost(user)
      const announce = new Announce({
        actor: alicePerson(),
        id: new URL(`${ALICE}/statuses/7/activity`),
        object: new URL(`${ORIGIN}/users/${user}/feed/${post.id}`),
      })
      await handleInboundAnnounce(inboxCtx(user), announce, ORIGIN)
      await handleInboundAnnounce(inboxCtx(user), announce, ORIGIN)
      expect(await notificationsOf(user)).toEqual([
        { link: `/u/${user}/posts/${post.id}`, title: 'Alice boosted your post', type: 'feed_boost' },
      ])
    })

    const TAG_RUNNING = 'https://tags.pub/user/running'
    const tagBoost = (user: string, postId: string) =>
      new Announce({
        actor: new URL(TAG_RUNNING),
        id: new URL(`${TAG_RUNNING}/announces/1`),
        object: new URL(`${ORIGIN}/users/${user}/feed/${postId}`),
      })
    const withTagAccount = () => ({
      ...fediverse(),
      [TAG_RUNNING]: actorDocument(TAG_RUNNING, 'running', '#running'),
    })

    test('a tag account’s boost of my post is stored but raises nothing', async () => {
      const user = getTestUser()
      const post = await ownPost(user)
      await handleInboundAnnounce(inboxCtx(user, withTagAccount()), tagBoost(user, post.id), ORIGIN)
      expect((await listFeedPostReactions(user, post.id, 100)).map((r) => [r.kind, r.actor_uri])).toEqual([
        ['announce', TAG_RUNNING],
      ])
      expect(await notificationsOf(user)).toEqual([])
    })

    test('with another tag actor host configured, a tags.pub account boosting is a person', async () => {
      const user = getTestUser()
      const post = await ownPost(user)
      await handleInboundAnnounce(
        inboxCtx(user, withTagAccount()),
        tagBoost(user, post.id),
        ORIGIN,
        undefined,
        undefined,
        async () => 'tags.example',
      )
      expect(await notificationsOf(user)).toEqual([
        { link: `/u/${user}/posts/${post.id}`, title: '#running boosted your post', type: 'feed_boost' },
      ])
    })

    test('a followee’s boost card raises one new-post naming booster and author', async () => {
      const user = getTestUser()
      await acceptFollow(user, ALICE, '@alice@mastodon.example')
      const announce = boostOfCarol(`${ALICE}/statuses/9/activity`)
      await handleInboundAnnounce(inboxCtx(user), announce, ORIGIN)
      await handleInboundAnnounce(inboxCtx(user), announce, ORIGIN)
      expect(await notificationsOf(user)).toEqual([
        { link: '/feed', title: 'alice boosted Carol', type: 'feed_post' },
      ])
    })

    const followTagActor = async (user: string, actorUri: string, tag: string) => {
      await upsertFeedFollowing(user, { actor_uri: actorUri, inbox_uri: `${actorUri}/inbox`, tag })
      await markFeedFollowingAccepted(user, actorUri)
    }

    test('a boost card from a followed tag raises one new-post naming the author and the tag', async () => {
      const user = getTestUser()
      await followTagActor(user, ALICE, 'running')
      const announce = boostOfCarol(`${ALICE}/statuses/9/activity`)
      await handleInboundAnnounce(inboxCtx(user), announce, ORIGIN)
      await handleInboundAnnounce(inboxCtx(user), announce, ORIGIN)
      expect(await listTimelineEntries(user, 10)).toHaveLength(1)
      expect(await notificationsOf(user)).toEqual([
        { link: '/feed?tag=running', title: 'Carol posted in #running', type: 'feed_post' },
      ])
    })

    test('a followed tag with its bell off raises nothing', async () => {
      const user = getTestUser()
      await followTagActor(user, ALICE, 'running')
      await updateFeedFollowedTagNotify(user, 'running', false)
      await handleInboundAnnounce(inboxCtx(user), boostOfCarol(`${ALICE}/statuses/9/activity`), ORIGIN)
      expect(await listTimelineEntries(user, 10)).toHaveLength(1)
      expect(await notificationsOf(user)).toEqual([])
    })

    test('a followed tag’s boost of a reply is a card but raises nothing', async () => {
      const user = getTestUser()
      await followTagActor(user, ALICE, 'running')
      await handleInboundAnnounce(
        inboxCtx(user, fediverse({ inReplyTo: 'https://elsewhere.example/notes/0' })),
        boostOfCarol(`${ALICE}/statuses/9/activity`),
        ORIGIN,
      )
      expect(await listTimelineEntries(user, 10)).toHaveLength(1)
      expect(await notificationsOf(user)).toEqual([])
    })

    describe('one post announced by two followed tags (#1767)', () => {
      const RUNNING = 'https://tags.example/user/running'
      const TRAIL = 'https://tags.example/user/trail'
      const hashtag = (tag: string) => ({
        href: `https://third.example/tags/${tag}`,
        name: `#${tag}`,
        type: 'Hashtag',
      })
      const docs = () => ({
        ...fediverse({
          '@context': ['https://www.w3.org/ns/activitystreams', { Hashtag: 'as:Hashtag' }],
          tag: [hashtag('running'), hashtag('trail')],
        }),
        [RUNNING]: actorDocument(RUNNING, 'running', '#running'),
        [TRAIL]: actorDocument(TRAIL, 'trail', '#trail'),
      })
      const tagAnnounce = (tagActor: string) =>
        new Announce({
          actor: new URL(tagActor),
          id: new URL(`${tagActor}/announces/1`),
          object: new URL(CAROL_NOTE),
          published: dateToTemporalInstant(
            new Date(tagActor === RUNNING ? '2026-07-01T11:00:00Z' : '2026-07-01T11:05:00Z'),
          ),
        })
      const announceBoth = async (user: string) => {
        await followTagActor(user, RUNNING, 'running')
        await followTagActor(user, TRAIL, 'trail')
        await handleInboundAnnounce(inboxCtx(user, docs()), tagAnnounce(RUNNING), ORIGIN)
        await handleInboundAnnounce(inboxCtx(user, docs()), tagAnnounce(TRAIL), ORIGIN)
      }
      const undoFrom = (user: string, tagActor: string) =>
        handleInboundUndo(
          inboxCtx(user, docs()),
          new Undo({ actor: new URL(tagActor), object: tagAnnounce(tagActor) }),
        )
      const boosters = async (user: string) =>
        (await listTimelineEntries(user, 10)).map((e) => [e.boost_of_uri, e.boosted_by_actor_uri])

      test('is one card and one new-post, found under both tags; a redelivery changes nothing', async () => {
        const user = getTestUser()
        await announceBoth(user)
        await handleInboundAnnounce(inboxCtx(user, docs()), tagAnnounce(TRAIL), ORIGIN)
        expect(await boosters(user)).toEqual([[CAROL_NOTE, RUNNING]])
        expect(await listTimelineEntries(user, 10, undefined, undefined, 'running')).toHaveLength(1)
        expect(await listTimelineEntries(user, 10, undefined, undefined, 'trail')).toHaveLength(1)
        expect(await notificationsOf(user)).toEqual([
          { link: '/feed?tag=running', title: 'Carol posted in #running', type: 'feed_post' },
        ])
      })

      test('an Undo from the first tag keeps the card under the second; an Undo from both removes it', async () => {
        const user = getTestUser()
        await announceBoth(user)
        await undoFrom(user, RUNNING)
        expect(await boosters(user)).toEqual([[CAROL_NOTE, TRAIL]])
        await undoFrom(user, TRAIL)
        expect(await listTimelineEntries(user, 10)).toHaveLength(0)
      })

      test('unfollowing one tag keeps the card; unfollowing both removes it', async () => {
        const user = getTestUser()
        await announceBoth(user)
        await deleteTimelineEntriesByActor(user, RUNNING)
        expect(await boosters(user)).toEqual([[CAROL_NOTE, TRAIL]])
        await deleteTimelineEntriesByActor(user, TRAIL)
        expect(await listTimelineEntries(user, 10)).toHaveLength(0)
      })

      test('a person’s boost of the same post is still its own card', async () => {
        const user = getTestUser()
        await acceptFollow(user, ALICE, '@alice@mastodon.example')
        await announceBoth(user)
        await handleInboundAnnounce(
          inboxCtx(user, docs()),
          boostOfCarol(`${ALICE}/statuses/9/activity`),
          ORIGIN,
        )
        expect((await boosters(user)).toSorted()).toEqual([
          [CAROL_NOTE, ALICE],
          [CAROL_NOTE, RUNNING],
        ])
      })
    })
  })

  test('Undo{Announce} retracts the boost card, scoped to the booster', async () => {
    const user = getTestUser()
    await acceptFollow(user, ALICE, '@alice@mastodon.example')
    const announce = boostOfCarol(`${ALICE}/statuses/9/activity`)
    await handleInboundAnnounce(inboxCtx(user, fediverse()), announce, ORIGIN)
    expect(await listTimelineEntries(user, 10)).toHaveLength(1)

    await handleInboundUndo(
      inboxCtx(user),
      new Undo({ actor: new URL('https://evil.example/users/mallory'), object: announce }),
    )
    expect(await listTimelineEntries(user, 10)).toHaveLength(1)

    await handleInboundUndo(inboxCtx(user), new Undo({ actor: new URL(ALICE), object: announce }))
    expect(await listTimelineEntries(user, 10)).toHaveLength(0)
  })

  test('an Announce from a non-followee (or a pending follow) is ignored', async () => {
    const user = getTestUser()
    // Pending, not accepted — a follow request can't inject posts.
    await upsertFeedFollowing(user, { actor_uri: ALICE, inbox_uri: `${ALICE}/inbox` })
    await handleInboundAnnounce(
      inboxCtx(user, fediverse()),
      boostOfCarol(`${ALICE}/statuses/9/activity`),
      ORIGIN,
    )
    expect(await listTimelineEntries(user, 10)).toHaveLength(0)
  })

  test('an Announce whose fetched Note claims another host than the announced id is ignored', async () => {
    const user = getTestUser()
    await acceptFollow(user, ALICE, '@alice@mastodon.example')
    // The announced id says third.example; the served document claims to be a
    // Note on elsewhere.example. A redirect or a lying host must never let a
    // followee substitute a document into our timeline.
    await handleInboundAnnounce(
      inboxCtx(user, fediverse({ id: 'https://elsewhere.example/notes/1' })),
      boostOfCarol(`${ALICE}/statuses/9/activity`),
      ORIGIN,
    )
    expect(await listTimelineEntries(user, 10)).toHaveLength(0)
  })

  test('an Announce of a Note that declares no attributedTo is ignored', async () => {
    const user = getTestUser()
    await acceptFollow(user, ALICE, '@alice@mastodon.example')
    const docs = fediverse()
    delete (docs[CAROL_NOTE] as Record<string, unknown>).attributedTo
    await handleInboundAnnounce(inboxCtx(user, docs), boostOfCarol(`${ALICE}/statuses/9/activity`), ORIGIN)
    expect(await listTimelineEntries(user, 10)).toHaveLength(0)
  })

  test('an INLINED Note in the Announce is ignored — nothing lives at the announced id', async () => {
    const user = getTestUser()
    await acceptFollow(user, ALICE, '@alice@mastodon.example')
    // The byline-forgery primitive: a followee embeds a whole Note (and its
    // author) in the activity body. Fedify would hand that back without any
    // fetch, and every host/attribution check would pass on the attacker's own
    // data. Nothing serves that id, so nothing is stored.
    await handleInboundAnnounce(
      inboxCtx(user, fediverse(null)),
      new Announce({
        actor: alicePerson(),
        id: new URL(`${ALICE}/statuses/9/activity`),
        object: new Note({
          attribution: new Person({
            id: new URL(CAROL),
            name: 'Carol (not really)',
            preferredUsername: 'carol',
          }),
          content: '<p>words Carol never wrote</p>',
          id: new URL(CAROL_NOTE),
          published: dateToTemporalInstant(new Date('2026-07-01T08:00:00Z')),
        }),
      }),
      ORIGIN,
    )
    expect(await listTimelineEntries(user, 10)).toHaveLength(0)
  })

  test('the same Announce yields a card built from the SERVED documents, not the embedded ones', async () => {
    const user = getTestUser()
    await acceptFollow(user, ALICE, '@alice@mastodon.example')
    // Same inlined forgery, but now Carol's server really does serve that id —
    // so the card exists, and every field is hers, not the attacker's.
    await handleInboundAnnounce(
      inboxCtx(user, fediverse()),
      new Announce({
        actor: alicePerson(),
        id: new URL(`${ALICE}/statuses/9/activity`),
        object: new Note({
          attribution: new Person({
            id: new URL(CAROL),
            name: 'Carol (not really)',
            preferredUsername: 'carol',
          }),
          content: '<p>words Carol never wrote</p>',
          id: new URL(CAROL_NOTE),
          published: dateToTemporalInstant(new Date('2026-07-01T08:00:00Z')),
        }),
      }),
      ORIGIN,
    )
    const entries = await listTimelineEntries(user, 10)
    expect(entries).toHaveLength(1)
    expect(entries[0].content).toContain('Carol’s post')
    expect(entries[0].content).not.toContain('never wrote')
    expect(entries[0].display_name).toBe('Carol')
  })

  test('a reaction from an actor whose id serves nothing is recorded without a byline', async () => {
    const user = getTestUser()
    const post = await ownPost(user)
    // An inlined Person can claim any name under a valid id, so the snapshot is
    // fetched from the id — and when that serves nothing, it stays empty rather
    // than repeating the sender's claim.
    await handleInboundLike(
      inboxCtx(user, {}),
      new Like({
        actor: alicePerson(),
        id: new URL(`${ALICE}#likes/3`),
        object: new URL(`${ORIGIN}/users/${user}/feed/${post.id}`),
      }),
    )
    const rows = await listFeedPostReactions(user, post.id, 100)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ actor_uri: ALICE, display_name: null, handle: null, kind: 'like' })
  })

  test('a post already in the timeline directly gets no boost card (dedupe)', async () => {
    const user = getTestUser()
    await acceptFollow(user, ALICE, '@alice@mastodon.example')
    await upsertTimelineEntry(user, {
      actor_uri: CAROL,
      content: '<p>Carol’s post</p>',
      object_uri: CAROL_NOTE,
      published_at: new Date('2026-07-01T08:00:00Z'),
    })

    await handleInboundAnnounce(
      inboxCtx(user, fediverse()),
      boostOfCarol(`${ALICE}/statuses/9/activity`),
      ORIGIN,
    )
    const entries = await listTimelineEntries(user, 10)
    expect(entries.map((e) => e.object_uri)).toEqual([CAROL_NOTE])
  })

  describe('a post opened by its URL (`/authorize_interaction`)', () => {
    const signers: string[] = []
    const recordingSigners = (ctx: ReturnType<typeof inboxCtx>) =>
      new Proxy(ctx, {
        get: (target, prop, receiver) =>
          prop === 'getDocumentLoader'
            ? async ({ identifier }: { identifier: string }) => {
                signers.push(identifier)
                return ctx.documentLoader
              }
            : (Reflect.get(target, prop, receiver) as unknown),
      })
    const open = (user: string) =>
      createFediverseResolver({
        federation: { createContext: () => recordingSigners(inboxCtx(user)) } as unknown as typeof fed,
        origin: ORIGIN,
      })(user, CAROL_NOTE)
    const shown = async (user: string) =>
      (await listTimelineEntries(user, 10)).map(({ boost_of_uri, object_uri }) => ({
        boost_of_uri,
        object_uri,
      }))
    const card = { boost_of_uri: CAROL_NOTE, object_uri: `${ALICE}/statuses/9/activity` }

    test('is stored outside the timeline, and a followee’s later boost still makes a card', async () => {
      const user = getTestUser()
      await acceptFollow(user, ALICE, '@alice@mastodon.example')
      const first = await open(user)
      expect(first).toMatchObject({
        entry: { actor_uri: CAROL, handle: '@carol@third.example', object_uri: CAROL_NOTE },
        kind: 'post',
        ok: true,
      })
      expect(await shown(user)).toEqual([])
      expect(await open(user)).toEqual(first)
      expect(signers.length).toBeGreaterThan(0)
      expect(new Set(signers)).toEqual(new Set([INSTANCE_ACTOR_ID]))

      await handleInboundAnnounce(inboxCtx(user), boostOfCarol(card.object_uri), ORIGIN)
      expect(await shown(user)).toEqual([card])
    })

    test('answers the boost card already showing it, which stays in the timeline', async () => {
      const user = getTestUser()
      await acceptFollow(user, ALICE, '@alice@mastodon.example')
      await handleInboundAnnounce(inboxCtx(user), boostOfCarol(card.object_uri), ORIGIN)
      expect(await open(user)).toMatchObject({ entry: card, ok: true })
      expect(await shown(user)).toEqual([card])
    })
  })

  describe('a boost and the author’s own delivery of one post, in either order (#1106)', () => {
    const carolsNote = (content: string) =>
      new Note({
        attribution: new URL(CAROL),
        content,
        id: new URL(CAROL_NOTE),
        published: dateToTemporalInstant(new Date('2026-07-01T08:00:00Z')),
      })
    const carolCreates = () =>
      new Create({
        actor: new URL(CAROL),
        id: new URL(`${CAROL_NOTE}#create`),
        object: carolsNote('<p>Carol’s post</p>'),
      })
    const aliceBoosts = (user: string) =>
      handleInboundAnnounce(inboxCtx(user), boostOfCarol(`${ALICE}/statuses/9/activity`), ORIGIN)
    const timeline = async (user: string) =>
      (await listTimelineEntries(user, 10)).map((e) => ({
        boost_of_uri: e.boost_of_uri,
        object_uri: e.object_uri,
      }))
    const followBoth = async (user: string) => {
      await acceptFollow(user, ALICE, '@alice@mastodon.example')
      await acceptFollow(user, CAROL, '@carol@third.example')
    }
    const directOnly = [{ boost_of_uri: null, object_uri: CAROL_NOTE }]

    test('boost first: the author’s Create replaces the boost card with the direct entry', async () => {
      const user = getTestUser()
      await followBoth(user)
      await aliceBoosts(user)
      expect(await timeline(user)).toEqual([
        { boost_of_uri: CAROL_NOTE, object_uri: `${ALICE}/statuses/9/activity` },
      ])

      await handleInboundCreate(inboxCtx(user), carolCreates(), ORIGIN)
      expect(await timeline(user)).toEqual(directOnly)
    })

    test('direct first: the later boost adds no card', async () => {
      const user = getTestUser()
      await followBoth(user)
      await handleInboundCreate(inboxCtx(user), carolCreates(), ORIGIN)
      await aliceBoosts(user)
      expect(await timeline(user)).toEqual(directOnly)
    })

    test('boost first, author followed later: their Update leaves only the edited direct entry', async () => {
      const user = getTestUser()
      await acceptFollow(user, ALICE, '@alice@mastodon.example')
      await aliceBoosts(user)
      await acceptFollow(user, CAROL, '@carol@third.example')

      await handleInboundUpdate(
        inboxCtx(user),
        new Update({
          actor: new URL(CAROL),
          id: new URL(`${CAROL_NOTE}#update-1`),
          object: carolsNote('<p>Carol’s edited post</p>'),
        }),
        ORIGIN,
      )
      const entries = await listTimelineEntries(user, 10)
      expect(entries).toHaveLength(1)
      expect(entries[0]).toMatchObject({ boost_of_uri: null, object_uri: CAROL_NOTE })
      expect(entries[0].content).toContain('edited')
    })
  })

  describe('an author we do not follow edits a post a followee boosted', () => {
    const MALLORY = 'https://mallory.example/users/mallory'
    const carolUpdates = (content: string, actor = CAROL, attributedTo = CAROL) =>
      new Update({
        actor: new URL(actor),
        id: new URL(`${CAROL_NOTE}#update-${content.length}`),
        object: new Note({
          attribution: new URL(attributedTo),
          content,
          id: new URL(CAROL_NOTE),
          published: dateToTemporalInstant(new Date('2026-07-01T08:00:00Z')),
          url: new URL('https://third.example/@carol/1'),
        }),
      })
    const boostedCard = async () => {
      const user = getTestUser()
      await acceptFollow(user, ALICE, '@alice@mastodon.example')
      await handleInboundAnnounce(inboxCtx(user), boostOfCarol(`${ALICE}/statuses/9/activity`), ORIGIN)
      return user
    }
    const cards = async (user: string) =>
      (await listTimelineEntries(user, 10)).map((e) => ({
        boost_of_uri: e.boost_of_uri,
        content: e.content,
        published_at: e.published_at.toISOString(),
      }))

    test('her signed Update refreshes the card in place and adds no direct entry', async () => {
      const user = await boostedCard()
      const [before] = await cards(user)

      await handleInboundUpdate(inboxCtx(user), carolUpdates('<p>Carol’s edited post</p>'), ORIGIN)

      expect(await cards(user)).toEqual([
        {
          boost_of_uri: CAROL_NOTE,
          content: '<p>Carol’s edited post</p>',
          published_at: before.published_at,
        },
      ])
    })

    test('an Update sent by anyone but the card’s author changes nothing', async () => {
      const user = await boostedCard()
      const before = await cards(user)

      await handleInboundUpdate(inboxCtx(user), carolUpdates('<p>forged</p>', MALLORY, MALLORY), ORIGIN)
      await handleInboundUpdate(inboxCtx(user), carolUpdates('<p>forged</p>', MALLORY, CAROL), ORIGIN)
      await handleInboundUpdate(inboxCtx(user), carolUpdates('<p>forged</p>', ALICE, ALICE), ORIGIN)

      expect(await cards(user)).toEqual(before)
    })

    test('her Update claiming another author changes nothing', async () => {
      const user = await boostedCard()
      const before = await cards(user)

      await handleInboundUpdate(inboxCtx(user), carolUpdates('<p>forged</p>', CAROL, MALLORY), ORIGIN)

      expect(await cards(user)).toEqual(before)
    })
  })

  test('an Announce whose id is off the booster’s host can’t overwrite another entry', async () => {
    const user = getTestUser()
    await acceptFollow(user, ALICE, '@alice@mastodon.example')
    // Another followee's post, already in the timeline. Its id is what the
    // hostile Announce claims as its OWN id — the global upsert key.
    const victimNote = 'https://other.example/notes/7'
    await upsertTimelineEntry(user, {
      actor_uri: 'https://other.example/users/victim',
      content: '<p>the victim’s own words</p>',
      handle: '@victim@other.example',
      object_uri: victimNote,
      published_at: new Date('2026-07-01T09:00:00Z'),
    })

    // Alice announces Carol's real Note, but mints the activity id on the
    // victim's host so the upsert would land on the victim's row.
    await handleInboundAnnounce(inboxCtx(user, fediverse()), boostOfCarol(victimNote), ORIGIN)

    const entries = await listTimelineEntries(user, 10)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      actor_uri: 'https://other.example/users/victim',
      boost_of_uri: null,
      boosted_by_actor_uri: null,
      content: '<p>the victim’s own words</p>',
      object_uri: victimNote,
    })
  })
})

describe('a local author’s edit reaches a local holder of a tag-carried boost card (#1852)', () => {
  const BERT = `${ORIGIN}/users/bert`
  const TAG = 'https://tags.example/user/running'
  const POST_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const BERT_NOTE = `${BERT}/feed/${POST_ID}`
  const OTHER_USER = 'carl'
  let other: TestDatabase
  let otherPool: UserDb

  const article = (title: string): DeliverableArticle => ({
    article: { blocks: [{ markdown: 'Hello', type: 'prose' }], title },
    created_at: new Date('2026-07-03T00:00:00Z'),
    id: POST_ID,
    image_token: 'tok',
    updated_at: new Date('2026-07-04T00:00:00Z'),
    visibility: 'public',
  })

  const docs = (): StubDocuments => ({
    [BERT]: actorDocument(BERT, 'bert', 'Bert'),
    [BERT_NOTE]: {
      '@context': 'https://www.w3.org/ns/activitystreams',
      attributedTo: BERT,
      content: '<p>Bert’s first words</p>',
      id: BERT_NOTE,
      published: '2026-07-03T00:00:00Z',
      type: 'Note',
    },
    [TAG]: actorDocument(TAG, 'running', '#running'),
  })

  beforeAll(async () => {
    await startTestDb()
    other = await createTestDatabase()
    otherPool = createRolePool({ connectionString: other.uri, max: 2 })
    _setDbForUser(OTHER_USER, otherPool)
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await otherPool.end()
    await other.drop()
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('the Update goes to the holder’s inbox only, and rewrites the card there', async () => {
    const user = getTestUser()
    await upsertFeedFollowing(user, { actor_uri: TAG, inbox_uri: `${TAG}/inbox`, tag: 'running' })
    await markFeedFollowingAccepted(user, TAG)
    await handleInboundAnnounce(
      inboxCtx(user, docs()),
      new Announce({ actor: new URL(TAG), id: new URL(`${TAG}/announces/1`), object: new URL(BERT_NOTE) }),
      ORIGIN,
    )
    expect((await listTimelineEntries(user, 10)).map((e) => [e.boost_of_uri, e.actor_uri])).toEqual([
      [BERT_NOTE, BERT],
    ])

    // Carl holds a card of the same Note too, but follows Bert: the followers delivery reaches him.
    await upsertTimelineEntry(OTHER_USER, {
      actor_uri: BERT,
      boost_of_uri: BERT_NOTE,
      boosted_by_actor_uri: TAG,
      content: '<p>Bert’s first words</p>',
      object_uri: `${TAG}/announces/1`,
      published_at: new Date('2026-07-03T00:00:00Z'),
    })
    await upsertFeedFollowing(OTHER_USER, { actor_uri: BERT, inbox_uri: `${BERT}/inbox` })
    await markFeedFollowingAccepted(OTHER_USER, BERT)

    const ctx = await fed.createContext(new URL(ORIGIN))
    const sendActivity = vi.fn().mockResolvedValue(undefined)
    Object.assign(ctx, { sendActivity })
    const deps: FeedDeliveryDeps = {
      apiBaseUrl: `${ORIGIN}/api`,
      federation: { createContext: async () => ctx } as unknown as FeedDeliveryDeps['federation'],
      listLocalBoostCardHolders: createLocalBoostCardHolders({
        listUsers: async () => [user, OTHER_USER],
      }),
      origin: ORIGIN,
    }
    await deliverFeedArticleUpdate(deps, 'bert', article('Bert’s edited words'))

    const toHolders = sendActivity.mock.calls.filter(([, recipient]) => typeof recipient !== 'string')
    expect(toHolders.map(([, recipient]) => recipient.inboxId.href)).toEqual([
      `${ORIGIN}/users/${user}/inbox`,
    ])
    const [[, , update]] = toHolders
    expect(update).toBeInstanceOf(Update)

    await handleInboundUpdate(inboxCtx(user, docs()), update as Update, ORIGIN)
    const [card] = await listTimelineEntries(user, 10)
    expect(card.boost_of_uri).toBe(BERT_NOTE)
    expect(card.content).toContain('Bert’s edited words')
  })
})
