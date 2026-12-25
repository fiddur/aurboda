/**
 * Integration tests for the Fedify actor + WebFinger surface, exercised through
 * `federation.fetch` against a real per-user database (no Express/nginx needed).
 */
import { integrateFederation } from '@fedify/express'
import { getDefaultActivityTransformers } from '@fedify/fedify'
import {
  Accept,
  type Activity,
  Create,
  Follow,
  Hashtag,
  Mention,
  Note,
  Person,
  Update,
} from '@fedify/fedify/vocab'
import express from 'express'
import supertest from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { insertActivity } from '../../db/activities/index.ts'
import { createChallenge } from '../../db/challenges.ts'
import { query } from '../../db/connection.ts'
import { getFeedFollowerByActor, upsertFeedFollower } from '../../db/feed-follower.ts'
import {
  getFeedFollowingByActor,
  markFeedFollowingAccepted,
  updateFeedFollowingNotify,
  upsertFeedFollowing,
} from '../../db/feed-following.ts'
import {
  createArticlePost,
  createFeedPost,
  createReplyPost,
  createTextPost,
  deleteFeedPostWithQuotes,
  type FeedPostInput,
  getFeedTombstone,
  listPublicFeedPostsPage,
} from '../../db/feed.ts'
import { listNotifications } from '../../db/notifications.ts'
import { addActivityPeople, insertPerson } from '../../db/people.ts'
import { getProfileAvatarVersion, upsertProfileAvatar } from '../../db/profile-avatar.ts'
import { upsertUserSettings } from '../../db/settings.ts'
import { listTimelineEntries, upsertTimelineEntry } from '../../db/timeline.ts'
import { createActorAcceptNormalizer, createActorHtmlRouter } from '../../routes/actor-html-router.ts'
import { createFeedTombstoneRouter } from '../../routes/feed-tombstone-router.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { actorDocument, inboxContext, stubDocumentLoader } from '../../test/inbox-context.ts'
import { buildFeedCreate, buildFeedUpdate } from './deliver.ts'
import {
  buildActorPerson,
  createFeedFederation,
  handleInboundAccept,
  handleInboundCreate,
  handleInboundFollow,
  handleInboundUpdate,
  ingestNoteForRecipient,
} from './federation.ts'
import { dateToTemporalInstant } from './temporal-interop.ts'
import { createAurbodaEnricher } from './timeline-enrich.ts'

const CONTAINER_TIMEOUT = 120_000
const ORIGIN = 'https://aurboda.example'

const insertExercise = (user: string): Promise<string> =>
  insertActivity(user, {
    activity_type: 'exercise',
    end_time: new Date('2026-07-01T07:11:00Z'),
    source: 'garmin',
    start_time: new Date('2026-07-01T06:30:00Z'),
    title: 'Morning run',
  })

const sharePost = (user: string, activityId: string, overrides: Partial<FeedPostInput> = {}) =>
  createFeedPost(user, {
    activity_id: activityId,
    include_chart: false,
    include_map: false,
    included_metrics: ['duration'],
    series_metrics: [],
    visibility: 'public',
    ...overrides,
  })

const hostChallenge = (user: string, is_public: boolean) =>
  createChallenge(user, {
    announce_winner: false,
    end_ts: new Date('2999-02-01T00:00:00Z'),
    is_public,
    name: 'Step Count',
    spec: {
      activity_type_id: null,
      aggregation: 'sum',
      bucket_size: '1d',
      filter_field: null,
      filter_value: null,
      measure: null,
      pattern: 'steps',
      source_type: 'metric',
      unit: 'steps',
    },
    start_ts: new Date('2999-01-01T00:00:00Z'),
    timezone: 'Europe/Stockholm',
  })

const notFound = () => new Response('nope', { status: 404 })
const fed = createFeedFederation(ORIGIN, `${ORIGIN}/api`)

const fetchAs2 = (path: string) =>
  fed.fetch(new Request(`${ORIGIN}${path}`, { headers: { Accept: 'application/activity+json' } }), {
    contextData: undefined,
    onNotFound: notFound,
    onNotAcceptable: notFound,
  })

describe('Feed federation actor + WebFinger', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('serves an actor document with a published RSA public key', async () => {
    const user = getTestUser()
    const res = await fetchAs2(`/users/${user}`)
    expect(res.status).toBe(200)
    const doc = (await res.json()) as Record<string, unknown>

    expect(doc.type).toBe('Person')
    expect(doc.id).toBe(`${ORIGIN}/users/${user}`)
    expect(doc.preferredUsername).toBe(user)
    expect(doc.inbox).toBe(`${ORIGIN}/users/${user}/inbox`)
    expect(doc.outbox).toBe(`${ORIGIN}/users/${user}/outbox`)
    expect(doc.followers).toBe(`${ORIGIN}/users/${user}/followers`)
    expect(doc.following).toBe(`${ORIGIN}/users/${user}/following`)
    expect(doc.publicKey).toBeDefined()
    const publicKey = doc.publicKey as { owner?: string; publicKeyPem?: string }
    expect(publicKey.owner).toBe(`${ORIGIN}/users/${user}`)
    expect(publicKey.publicKeyPem).toContain('BEGIN PUBLIC KEY')
    // Default account is open — not a locked (manual-approval) account.
    expect(doc.manuallyApprovesFollowers).toBe(false)
    // Human-facing profile link, so clients send browsers to the SPA page
    // instead of the 406-answering actor document (#1047).
    expect(doc.url).toBe(`${ORIGIN}/u/${user}`)
  })

  test('versions the actor icon URL by the avatar upload time', async () => {
    const user = getTestUser()
    // No uploaded avatar: the deterministic identicon needs no version param.
    const before = await fetchAs2(`/users/${user}`)
    const beforeDoc = (await before.json()) as { icon: { url: string } }
    expect(beforeDoc.icon.url).toBe(`${ORIGIN}/u/${user}/avatar.png`)

    await upsertProfileAvatar(user, 'image/webp', Buffer.from('img'))
    const version = await getProfileAvatarVersion(user)
    const after = await fetchAs2(`/users/${user}`)
    const afterDoc = (await after.json()) as { icon: { url: string } }
    // Remote servers re-download an avatar only when its URL changes, so the
    // upload MUST change the URL.
    expect(afterDoc.icon.url).toBe(`${ORIGIN}/u/${user}/avatar.png?v=${version?.getTime()}`)

    // …and so must every re-upload after it. The version is `updated_at` at
    // millisecond resolution in the URL, so pause past that before re-uploading.
    await new Promise((resolve) => setTimeout(resolve, 5))
    await upsertProfileAvatar(user, 'image/png', Buffer.from('img2'))
    const reuploaded = await fetchAs2(`/users/${user}`)
    const reuploadedDoc = (await reuploaded.json()) as { icon: { url: string } }
    expect(reuploadedDoc.icon.url).not.toBe(afterDoc.icon.url)
  })

  test('buildActorPerson (the Update{Person} payload) matches the served actor document', async () => {
    const user = getTestUser()
    await upsertProfileAvatar(user, 'image/webp', Buffer.from('img'))
    const ctx = fed.createContext(new URL(ORIGIN), undefined)
    const person = await buildActorPerson(ctx, user, ORIGIN)
    expect(person?.id?.href).toBe(`${ORIGIN}/users/${user}`)
    const served = await fetchAs2(`/users/${user}`)
    const servedDoc = (await served.json()) as Record<string, unknown>
    const builtDoc = (await person!.toJsonLd({ format: 'compact' })) as Record<string, unknown>
    // The profile-change Update embeds exactly what the actor URL serves.
    expect(builtDoc).toEqual(servedDoc)
  })

  test('serves the NodeInfo JRD at /.well-known/nodeinfo (#1047)', async () => {
    const res = await fed.fetch(new Request(`${ORIGIN}/.well-known/nodeinfo`), {
      contextData: undefined,
      onNotAcceptable: notFound,
      onNotFound: notFound,
    })
    expect(res.status).toBe(200)
    const doc = (await res.json()) as { links: { href: string; rel: string }[] }
    const link = doc.links.find((l) => l.rel === 'http://nodeinfo.diaspora.software/ns/schema/2.1')
    expect(link?.href).toBe(`${ORIGIN}/nodeinfo/2.1`)
  })

  test('serves NodeInfo 2.1 identifying the software (#1047)', async () => {
    const res = await fed.fetch(new Request(`${ORIGIN}/nodeinfo/2.1`), {
      contextData: undefined,
      onNotAcceptable: notFound,
      onNotFound: notFound,
    })
    expect(res.status).toBe(200)
    const doc = (await res.json()) as Record<string, unknown>
    expect(doc.version).toBe('2.1')
    expect(doc.software).toMatchObject({ name: 'aurboda', version: 'dev' })
    expect(doc.protocols).toEqual(['activitypub'])
  })

  test('advertises manuallyApprovesFollowers when the user requires manual approval', async () => {
    const user = getTestUser()
    await upsertUserSettings(user, { manually_approve_followers: true })
    const res = await fetchAs2(`/users/${user}`)
    expect(res.status).toBe(200)
    const doc = (await res.json()) as Record<string, unknown>
    expect(doc.manuallyApprovesFollowers).toBe(true)
  })

  test('names the actor by the display name, and leaves the name out without one', async () => {
    const user = getTestUser()
    const without = (await (await fetchAs2(`/users/${user}`)).json()) as Record<string, unknown>
    expect(without.name).toBeUndefined()

    await upsertUserSettings(user, { display_name: 'Ada Lovelace' })
    const named = (await (await fetchAs2(`/users/${user}`)).json()) as Record<string, unknown>
    expect(named.name).toBe('Ada Lovelace')
    expect(named.preferredUsername).toBe(user)
  })

  test('builds https URLs from the canonical origin even when the request arrives over http', async () => {
    // Simulates a request reaching the backend over loopback http behind a
    // TLS-terminating proxy; the pinned origin must still yield https URLs
    // (Mastodon rejects http actors).
    const user = getTestUser()
    const res = await fed.fetch(
      new Request(`http://aurboda.example/users/${user}`, {
        headers: { Accept: 'application/activity+json' },
      }),
      { contextData: undefined, onNotAcceptable: notFound, onNotFound: notFound },
    )
    expect(res.status).toBe(200)
    const doc = (await res.json()) as Record<string, unknown>
    expect(doc.id).toBe(`https://aurboda.example/users/${user}`)
    expect(doc.inbox).toBe(`https://aurboda.example/users/${user}/inbox`)
  })

  test('resolves the actor via WebFinger by acct handle', async () => {
    const user = getTestUser()
    const res = await fed.fetch(
      new Request(`${ORIGIN}/.well-known/webfinger?resource=acct:${user}@aurboda.example`),
      { contextData: undefined, onNotFound: notFound, onNotAcceptable: notFound },
    )
    expect(res.status).toBe(200)
    const jrd = (await res.json()) as { subject: string; links: { rel: string; href?: string }[] }
    expect(jrd.subject).toBe(`acct:${user}@aurboda.example`)
    const self = jrd.links.find((l) => l.rel === 'self')
    expect(self?.href).toBe(`${ORIGIN}/users/${user}`)
  })

  test('WebFinger names where other servers send this user to interact', async () => {
    const res = await fed.fetch(
      new Request(`${ORIGIN}/.well-known/webfinger?resource=acct:${getTestUser()}@aurboda.example`),
      { contextData: undefined, onNotFound: notFound, onNotAcceptable: notFound },
    )
    const jrd = (await res.json()) as { links: { rel: string }[] }
    expect(jrd.links.filter((l) => l.rel === 'http://ostatus.org/schema/1.0/subscribe')).toEqual([
      {
        rel: 'http://ostatus.org/schema/1.0/subscribe',
        template: `${ORIGIN}/authorize_interaction?uri={uri}`,
      },
    ])
  })

  test('404s the actor for an invalid username (never touches the database)', async () => {
    const res = await fetchAs2('/users/Invalid..Name')
    expect(res.status).toBe(404)
  })

  test('serves the followers collection from feed_follower (accepted only)', async () => {
    const user = getTestUser()
    await upsertFeedFollower(user, {
      accepted: true,
      actor_uri: 'https://mastodon.example/users/alice',
      inbox_uri: 'https://mastodon.example/users/alice/inbox',
      shared_inbox_uri: 'https://mastodon.example/inbox',
    })
    // A pending (unapproved) follower is excluded from the public collection + count.
    await upsertFeedFollower(user, {
      accepted: false,
      actor_uri: 'https://mastodon.example/users/pending',
      inbox_uri: 'https://mastodon.example/users/pending/inbox',
    })
    const res = await fetchAs2(`/users/${user}/followers`)
    expect(res.status).toBe(200)
    const doc = (await res.json()) as { totalItems?: number; orderedItems?: string[] }
    expect(doc.totalItems).toBe(1)
    expect(doc.orderedItems).toContain('https://mastodon.example/users/alice')
    expect(doc.orderedItems).not.toContain('https://mastodon.example/users/pending')
  })

  test('serves the following collection with only accepted follows', async () => {
    const user = getTestUser()
    // One accepted, one still pending.
    await upsertFeedFollowing(user, {
      actor_uri: 'https://mastodon.example/users/carol',
      inbox_uri: 'https://mastodon.example/users/carol/inbox',
    })
    await markFeedFollowingAccepted(user, 'https://mastodon.example/users/carol')
    await upsertFeedFollowing(user, {
      actor_uri: 'https://remote.example/users/dave',
      inbox_uri: 'https://remote.example/users/dave/inbox',
    })

    const res = await fetchAs2(`/users/${user}/following`)
    expect(res.status).toBe(200)
    const doc = (await res.json()) as { totalItems?: number; orderedItems?: string[] }
    expect(doc.totalItems).toBe(1)
    expect(doc.orderedItems).toContain('https://mastodon.example/users/carol')
    expect(doc.orderedItems).not.toContain('https://remote.example/users/dave')
  })

  test('serves a paginated outbox: root has totalItems + first page link, page has the Create', async () => {
    const user = getTestUser()
    const activityId = await insertExercise(user)
    const post = await sharePost(user, activityId)

    const root = (await (await fetchAs2(`/users/${user}/outbox`)).json()) as {
      totalItems?: number
      first?: string
      orderedItems?: unknown[]
    }
    expect(root.totalItems).toBe(1)
    expect(root.first).toBe(`${ORIGIN}/users/${user}/outbox?cursor=0`)
    expect(root.orderedItems).toBeUndefined()

    const page = (await (await fetchAs2(`/users/${user}/outbox?cursor=0`)).json()) as {
      orderedItems?: unknown[]
    }
    const items = page.orderedItems ?? []
    expect(items).toHaveLength(1)
    const create = items[0] as { type: string; object: { id: string; type: string | string[] } }
    expect(create.type).toBe('Create')
    expect(create.object.id).toBe(`${ORIGIN}/users/${user}/feed/${post.id}`)
    // The one path where the wrapped object is not the outermost document:
    // the dual type must survive the collection page's serialization.
    expect(create.object.type).toEqual(['Note', 'quant:Exercise'])
  })

  test('serves an individual public post object as a Note at its canonical id', async () => {
    const user = getTestUser()
    const activityId = await insertExercise(user)
    const post = await sharePost(user, activityId)

    const res = await fetchAs2(`/users/${user}/feed/${post.id}`)
    expect(res.status).toBe(200)
    const doc = (await res.json()) as {
      type: string | string[]
      id: string
      attributedTo?: string
      published?: string
    }
    // Dual-typed Note-first: Mastodon renders the Note, QuantPub peers read the extension.
    expect(doc.type).toEqual(['Note', 'quant:Exercise'])
    expect(doc.id).toBe(`${ORIGIN}/users/${user}/feed/${post.id}`)
    expect(doc.attributedTo).toBe(`${ORIGIN}/users/${user}`)
    // `published` is the post's share time (created_at), not the fetch time, so
    // remote servers order it correctly.
    expect(doc.published).toBeDefined()
    expect(new Date(doc.published ?? '').getTime()).toBe(post.created_at.getTime())
  })

  test('serves a hosted challenge, public or unlisted, as a dual-typed Event at its id', async () => {
    const user = getTestUser()
    for (const isPublic of [true, false]) {
      const challenge = await hostChallenge(user, isPublic)
      const res = await fetchAs2(`/users/${user}/challenges/${challenge.slug}`)
      expect(res.status).toBe(200)
      const doc = (await res.json()) as Record<string, unknown>
      expect(doc).toMatchObject({
        attributedTo: `${ORIGIN}/users/${user}`,
        id: `${ORIGIN}/users/${user}/challenges/${challenge.slug}`,
        joinMode: 'free',
        name: 'Step Count',
        'quant:bucket': '1d',
        'quant:metric': 'steps',
        'quant:scoring': 'sum',
        'quant:structuredUrl': `${ORIGIN}/api/public/${user}/challenges/${challenge.slug}`,
        'quant:unit': '1',
        timezone: 'Europe/Stockholm',
        type: ['Event', 'quant:Challenge'],
        url: `${ORIGIN}/u/${user}/${challenge.slug}`,
      })
      expect(doc['@context']).toContainEqual({
        joinMode: 'https://w3id.org/fep/8a8e/joinMode',
        timezone: 'https://w3id.org/fep/8a8e/timezone',
      })
      if (isPublic) expect(doc.to).toBeDefined()
      else expect(doc).not.toHaveProperty('to')
    }
  })

  test('404s an unknown challenge slug', async () => {
    const res = await fetchAs2(`/users/${getTestUser()}/challenges/nosuchslug`)
    expect(res.status).toBe(404)
  })

  test('a served post object carries the QuantPub extension (#896)', async () => {
    const user = getTestUser()
    const activityId = await insertExercise(user)
    const post = await sharePost(user, activityId, {
      included_metrics: ['duration'],
      series_metrics: ['heart_rate'],
    })

    const doc = (await (await fetchAs2(`/users/${user}/feed/${post.id}`)).json()) as {
      '@context': unknown[]
      startTime?: string
      endTime?: string
      'quant:activityType'?: string
      'quant:metrics'?: { key: string; value: number; unit?: string }[]
      'quant:series'?: { metric: string; href: string; mediaType: string }[]
      'quant:structuredUrl'?: string
    }
    // The AS2 window is native (FEP reuses startTime/endTime), quant: terms ride the splice.
    expect(new Date(doc.startTime ?? '').toISOString()).toBe('2026-07-01T06:30:00.000Z')
    expect(new Date(doc.endTime ?? '').toISOString()).toBe('2026-07-01T07:11:00.000Z')
    expect(doc['quant:activityType']).toBe('exercise')
    expect(doc['quant:metrics']).toEqual([{ key: 'duration', unit: 'seconds', value: 2460 }])
    expect(doc['quant:structuredUrl']).toBe(`${ORIGIN}/api/public/${user}/feed/${post.id}`)
    const series = doc['quant:series'] ?? []
    expect(series).toHaveLength(1)
    expect(series[0].metric).toBe('heartRate')
    expect(series[0].href).toContain(`${ORIGIN}/api/public/${user}/series?`)
    expect(series[0].href).toContain('metric=heartRate')
    // The inline @context defines the quant prefix and the @json literal terms.
    expect(doc['@context']).toContainEqual({
      quant: 'https://w3id.org/quantpub#',
      'quant:exercises': { '@type': '@json' },
      'quant:metrics': { '@type': '@json' },
      'quant:series': { '@type': '@json' },
    })
  })

  test('a followers-only delivery Note carries the token on quant:structuredUrl but no series', async () => {
    const user = getTestUser()
    const activityId = await insertExercise(user)
    const post = await sharePost(user, activityId, {
      included_metrics: ['duration'],
      series_metrics: ['heart_rate'],
      visibility: 'followers',
    })

    // A followers-only object never resolves publicly — build the delivered
    // Update directly (same Note builder as the delivered Create).
    const ctx = await fed.createContext(new URL(ORIGIN))
    const update = await buildFeedUpdate(
      ctx,
      user,
      post,
      {
        activity_type: 'exercise',
        end_time: new Date('2026-07-01T07:11:00Z'),
        start_time: new Date('2026-07-01T06:30:00Z'),
        title: 'Morning run',
      },
      `${ORIGIN}/api`,
    )
    const doc = (await update.toJsonLd({ format: 'compact' })) as {
      object?: { 'quant:structuredUrl'?: string; 'quant:series'?: unknown }
    }
    expect(doc.object?.['quant:structuredUrl']).toBe(
      `${ORIGIN}/api/public/${user}/feed/${post.id}?token=${post.image_token}`,
    )
    // The public /series endpoint would 404 a followers-only post, so no links.
    expect(doc.object?.['quant:series']).toBeUndefined()
  })

  test('a followers-only post without images gets its native chart on the receiving instance (#1223)', async () => {
    const user = getTestUser()
    const actorUri = `${ORIGIN}/users/${user}`
    await upsertFeedFollowing(user, { actor_uri: actorUri, inbox_uri: `${actorUri}/inbox` })
    await markFeedFollowingAccepted(user, actorUri)
    const post = await sharePost(user, await insertExercise(user), { visibility: 'followers' })
    const ctx = await fed.createContext(new URL(ORIGIN))
    const built = await buildFeedCreate(
      ctx,
      user,
      post,
      {
        activity_type: 'exercise',
        end_time: new Date('2026-07-01T07:11:00Z'),
        start_time: new Date('2026-07-01T06:30:00Z'),
        title: 'Morning run',
      },
      `${ORIGIN}/api`,
    )
    const wire = (await built.toJsonLd({ format: 'compact' })) as { object: Record<string, unknown> }
    expect(wire.object.attachment).toBeUndefined()

    const tokens: (string | undefined)[] = []
    const realEnrich = createAurbodaEnricher(ORIGIN)
    const enrich = (objectUri: string, token?: string) => {
      tokens.push(token)
      return realEnrich(objectUri, token)
    }
    const deliver = async (doc: unknown) => {
      // Parsed from the received JSON like Fedify's inbox does, so the typed Note lacks the quant terms.
      const create = await Create.fromJsonLd(doc, {
        contextLoader: ctx.contextLoader,
        documentLoader: ctx.documentLoader,
      })
      await handleInboundCreate(inboxContext(fed, ORIGIN, user), create, ORIGIN, undefined, enrich)
      const [entry] = await listTimelineEntries(user, 10)
      return entry
    }

    const withoutToken = { ...wire, object: { ...wire.object, 'quant:structuredUrl': undefined } }
    expect((await deliver(JSON.parse(JSON.stringify(withoutToken)))).structured).toBeNull()
    expect(tokens).toEqual([undefined])

    const entry = await deliver(wire)
    expect(tokens).toEqual([undefined, post.image_token])
    expect(entry.structured).toMatchObject({ activityType: 'exercise', kind: 'activity' })
  })

  test("an activity Note carries the post's Hashtags and links them in its content", async () => {
    const user = getTestUser()
    const activityId = await insertExercise(user)
    const post = await sharePost(user, activityId, { message: 'Easy #Zone2 run', tags: ['aurboda', 'zone2'] })
    const ctx = await fed.createContext(new URL(ORIGIN))
    const activity = {
      activity_type: 'exercise',
      end_time: new Date('2026-07-01T07:11:00Z'),
      start_time: new Date('2026-07-01T06:30:00Z'),
      title: 'Morning run',
    }
    const create = await buildFeedCreate(ctx, user, post, activity, `${ORIGIN}/api`)
    const note = await create.getObject()
    expect(note).toBeInstanceOf(Note)
    if (!(note instanceof Note)) return
    const names: (string | undefined)[] = []
    for await (const tag of note.getTags()) {
      names.push(tag instanceof Hashtag ? tag.name?.toString() : undefined)
    }
    expect(names).toEqual(['#aurboda', '#zone2'])
    const content = note.content?.toString() ?? ''
    const link = (tag: string, text: string) =>
      `<a href="${ORIGIN}/u/${user}?tag=${tag}" class="mention hashtag" rel="tag">#<span>${text}</span></a>`
    expect(content).toContain(`Easy ${link('zone2', 'Zone2')} run`)
    expect(content).toContain(`<p>${link('aurboda', 'aurboda')}</p>`)
  })

  test("an activity Note adds each exercise's trend only when the post shares both", async () => {
    const user = getTestUser()
    const lift = (day: string, weight: number) =>
      insertActivity(user, {
        activity_type: 'strength_training',
        data: { sets: [{ exercise: 'Bench Press', reps: 8, weight }] },
        end_time: new Date(`${day}T08:55:00Z`),
        source: 'gravl',
        start_time: new Date(`${day}T08:00:00Z`),
        title: 'Push day',
      })
    await lift('2026-06-24', 70)
    const activityId = await lift('2026-07-01', 80)
    const activity = {
      activity_type: 'strength_training',
      end_time: new Date('2026-07-01T08:55:00Z'),
      start_time: new Date('2026-07-01T08:00:00Z'),
      title: 'Push day',
    }
    const ctx = await fed.createContext(new URL(ORIGIN))
    const contentOf = async (overrides: Partial<FeedPostInput>) => {
      const post = await sharePost(user, activityId, overrides)
      const note = await (await buildFeedCreate(ctx, user, post, activity, `${ORIGIN}/api`)).getObject()
      return note instanceof Note ? (note.content?.toString() ?? '') : ''
    }

    expect(await contentOf({ include_exercise_trends: true, include_exercises: true })).toContain(
      'Bench Press: 8×80 kg · e1RM 101.3 kg · volume 640 kg · PR e1RM · PR weight · trend e1RM 85.2 kg ↗ 101.3 kg, volume 537.8 kg ↗ 640 kg',
    )
    const exercisesOnly = await contentOf({ include_exercises: true })
    expect(exercisesOnly).toContain('Bench Press: 8×80 kg')
    expect(exercisesOnly).not.toContain('trend')
    expect(await contentOf({ include_exercise_trends: true })).not.toContain('Bench Press')
  })

  test('an activity Note mentions only the people switched on, by account, and nothing else about anyone', async () => {
    const user = getTestUser()
    const activityId = await insertExercise(user)
    const mentioned = await insertPerson(user, {
      actor_cache: { actor_handle: '@anna@friends.example', actor_icon: null, actor_name: 'Anna A' },
      actor_uri: 'https://friends.example/users/anna',
      name: 'Anna Private',
    })
    const unmentioned = await insertPerson(user, { name: 'Bo Secret' })
    await addActivityPeople(user, activityId, [mentioned.id, unmentioned.id])
    const post = await sharePost(user, activityId, {
      mentions: [{ actor_uri: 'https://friends.example/users/anna', handle: '@anna@friends.example' }],
      visibility: 'followers',
    })
    const ctx = await fed.createContext(new URL(ORIGIN))
    const activity = {
      activity_type: 'exercise',
      end_time: new Date('2026-07-01T07:11:00Z'),
      start_time: new Date('2026-07-01T06:30:00Z'),
      title: 'Morning run',
    }
    const create = await buildFeedCreate(ctx, user, post, activity, `${ORIGIN}/api`)
    const note = await create.getObject()
    expect(note).toBeInstanceOf(Note)
    if (!(note instanceof Note)) return
    const mentions: string[] = []
    for await (const tag of note.getTags()) {
      if (tag instanceof Mention) mentions.push(`${tag.name?.toString()} ${tag.href?.href}`)
    }
    expect(mentions).toEqual(['@anna@friends.example https://friends.example/users/anna'])
    expect(note.ccIds.map((u) => u.href)).toContain('https://friends.example/users/anna')
    expect(create.ccIds.map((u) => u.href)).toContain('https://friends.example/users/anna')
    expect(note.content?.toString()).toContain(
      '<p>with <span class="h-card"><a href="https://friends.example/users/anna" class="u-url mention">@anna@friends.example</a></span></p>',
    )

    const wire = JSON.stringify(await create.toJsonLd({ format: 'compact' }))
    for (const secret of ['Anna Private', 'Bo Secret', mentioned.id, unmentioned.id]) {
      expect(wire).not.toContain(secret)
    }
  })

  test('the quant extension survives the transformers Fedify applies before sending (#1040)', async () => {
    const user = getTestUser()
    const activityId = await insertExercise(user)
    const post = await sharePost(user, activityId, { included_metrics: ['duration'] })
    const ctx = await fed.createContext(new URL(ORIGIN))
    const activity = {
      activity_type: 'exercise',
      end_time: new Date('2026-07-01T07:11:00Z'),
      start_time: new Date('2026-07-01T06:30:00Z'),
      title: 'Morning run',
    }
    type Delivered = { object?: { type?: unknown; 'quant:activityType'?: string; 'quant:metrics'?: unknown } }

    for (const build of [buildFeedCreate, buildFeedUpdate]) {
      const built = await build(ctx, user, post, activity, `${ORIGIN}/api`)
      // `sendActivity` runs every default transformer (`actorDehydrator` clones
      // the activity unconditionally once it has an actor) before serialising.
      const sent = getDefaultActivityTransformers<void>().reduce<Activity>(
        (a, transform) => transform(a, ctx),
        built,
      )
      expect(sent).not.toBe(built)

      const delivered = (await sent.toJsonLd({ format: 'compact' })) as Delivered
      expect(delivered.object?.type).toEqual(['Note', 'quant:Exercise'])
      expect(delivered.object?.['quant:activityType']).toBe('exercise')
      expect(delivered.object?.['quant:metrics']).toEqual([{ key: 'duration', unit: 'seconds', value: 2460 }])
      // The un-cloned activity serialises to exactly the same wire document.
      expect(await built.toJsonLd({ format: 'compact' })).toEqual(delivered)
    }
  })

  test('federates an article as a Create{Note} in the outbox and serves its object (#937)', async () => {
    const user = getTestUser()
    const post = await createArticlePost(user, {
      article: {
        blocks: [
          { markdown: 'My **analysis**.', type: 'prose' },
          {
            caption: 'HR',
            end: '2026-07-02T00:00:00Z',
            metric: 'heart_rate',
            start: '2026-07-01T00:00:00Z',
            type: 'chart',
          },
        ],
        title: 'Weekly review',
      },
      visibility: 'public',
    })
    // An article federates as a Note at the standard post object id (Mastodon
    // discards Article content, so a Note is what renders the prose).
    const noteId = `${ORIGIN}/users/${user}/feed/${post.id}`

    const page = (await (await fetchAs2(`/users/${user}/outbox?cursor=0`)).json()) as {
      orderedItems?: unknown[]
    }
    const items = page.orderedItems ?? []
    expect(items).toHaveLength(1)
    const create = items[0] as { type: string; object: string | { id: string; type: string } }
    expect(create.type).toBe('Create')
    const object = typeof create.object === 'string' ? { id: create.object, type: '' } : create.object
    expect(object.id).toBe(noteId)

    // The object dispatcher serves the article as a Note: title in `name`, the
    // prose (rendered markdown) in `content` so Mastodon shows it.
    const res = await fetchAs2(`/users/${user}/feed/${post.id}`)
    expect(res.status).toBe(200)
    const doc = (await res.json()) as { type: string; id: string; name?: string; content?: string }
    expect(doc.type).toBe('Note')
    expect(doc.id).toBe(noteId)
    expect(doc.name).toBe('Weekly review')
    // Title leads the content (Mastodon ignores a Note's name); prose follows.
    expect(doc.content).toContain('<strong>Weekly review</strong>')
    expect(doc.content).toContain('<strong>analysis</strong>')
  })

  test('federates a reply as a Create{Note inReplyTo} and serves its object', async () => {
    const user = getTestUser()
    const target = 'https://mastodon.example/users/alice/statuses/9'
    const targetActor = 'https://mastodon.example/users/alice'
    const post = await createReplyPost(user, {
      in_reply_to_actor_uri: targetActor,
      in_reply_to_handle: '@alice@mastodon.example',
      in_reply_to_uri: target,
      message: 'Nice **run**!',
      visibility: 'unlisted',
    })
    const noteId = `${ORIGIN}/users/${user}/feed/${post.id}`

    const page = (await (await fetchAs2(`/users/${user}/outbox?cursor=0`)).json()) as {
      orderedItems?: unknown[]
    }
    const create = (page.orderedItems ?? [])[0] as {
      type: string
      object: string | { id: string; inReplyTo?: string }
    }
    expect(create.type).toBe('Create')
    const object = typeof create.object === 'string' ? { id: create.object } : create.object
    expect(object.id).toBe(noteId)

    const res = await fetchAs2(`/users/${user}/feed/${post.id}`)
    expect(res.status).toBe(200)
    const doc = (await res.json()) as {
      type: string
      id: string
      content?: string
      inReplyTo?: string
      cc?: string | string[]
      tag?: unknown
    }
    expect(doc.type).toBe('Note')
    expect(doc.id).toBe(noteId)
    expect(doc.inReplyTo).toBe(target)
    expect(doc.content).toContain('class="u-url mention"')
    expect(doc.content).toContain('<strong>run</strong>')
    // The replied-to author is addressed AND tagged, so their server accepts and
    // links the reply even though they don't follow us.
    expect(JSON.stringify(doc.cc)).toContain(targetActor)
    const tags = Array.isArray(doc.tag) ? doc.tag : [doc.tag]
    expect(JSON.stringify(tags)).toContain('"Mention"')
    expect(JSON.stringify(tags)).toContain('@alice@mastodon.example')
  })

  test('federates a text post as a Create{Note} without a name and serves its object', async () => {
    const user = getTestUser()
    const post = await createTextPost(user, {
      message: 'Hello **world**\nhttps://example.org/a',
      visibility: 'public',
    })
    const noteId = `${ORIGIN}/users/${user}/feed/${post.id}`

    const page = (await (await fetchAs2(`/users/${user}/outbox?cursor=0`)).json()) as {
      orderedItems?: { type: string; object: string | { id: string } }[]
    }
    const create = (page.orderedItems ?? [])[0]!
    expect(create.type).toBe('Create')
    expect(typeof create.object === 'string' ? create.object : create.object.id).toBe(noteId)

    const res = await fetchAs2(`/users/${user}/feed/${post.id}`)
    expect(res.status).toBe(200)
    const doc = (await res.json()) as { type: string; id: string; content?: string; name?: string }
    expect(doc.type).toBe('Note')
    expect(doc.id).toBe(noteId)
    expect(doc).not.toHaveProperty('name')
    expect(doc.content).toBe(
      '<p>Hello **world**<br><a href="https://example.org/a" rel="nofollow noopener noreferrer" target="_blank">https://example.org/a</a></p>',
    )
  })

  test('the profile listing hides replies while the outbox still lists them', async () => {
    const user = getTestUser()
    const activityId = await insertExercise(user)
    const share = await sharePost(user, activityId)
    const reply = await createReplyPost(user, {
      in_reply_to_actor_uri: 'https://mastodon.example/users/alice',
      in_reply_to_handle: '@alice@mastodon.example',
      in_reply_to_uri: 'https://mastodon.example/users/alice/statuses/9',
      message: 'hi',
      visibility: 'public',
    })

    const page = (await (await fetchAs2(`/users/${user}/outbox?cursor=0`)).json()) as {
      orderedItems?: unknown[]
    }
    expect(page.orderedItems ?? []).toHaveLength(2)
    // The public-profile listing (feed-public-router) uses the same query with
    // `includeReplies: false`.
    const profile = await listPublicFeedPostsPage(user, 20, 0, { includeReplies: false })
    expect(profile.map((p) => p.id)).toEqual([share.id])
    expect(profile.map((p) => p.id)).not.toContain(reply.id)
  })

  test('serves the merged-span duration for a shared merged activity (#881)', async () => {
    const user = getTestUser()
    // Anchor 08:00–08:40 (40m) overlaps a second 08:20–09:00 → merged span is 1h.
    const anchorId = await insertActivity(user, {
      activity_type: 'exercise',
      end_time: new Date('2026-07-01T08:40:00Z'),
      source: 'garmin',
      start_time: new Date('2026-07-01T08:00:00Z'),
      title: 'Merged run',
    })
    await insertActivity(user, {
      activity_type: 'exercise',
      end_time: new Date('2026-07-01T09:00:00Z'),
      source: 'strava',
      start_time: new Date('2026-07-01T08:20:00Z'),
      title: 'Second half',
    })
    const post = await sharePost(user, anchorId) // included_metrics: ['duration']

    const doc = (await (await fetchAs2(`/users/${user}/feed/${post.id}`)).json()) as { content: string }
    // The served Note reports the merged span the user saw, not the 40m anchor slice.
    expect(doc.content).toContain('Duration 1h')
    expect(doc.content).not.toContain('40m')
  })

  test('excludes followers-only posts from the outbox and 404s their object', async () => {
    const user = getTestUser()
    const activityId = await insertExercise(user)
    const post = await sharePost(user, activityId, { visibility: 'followers' })

    const outbox = (await (await fetchAs2(`/users/${user}/outbox`)).json()) as { totalItems?: number }
    expect(outbox.totalItems).toBe(0)
    const page = (await (await fetchAs2(`/users/${user}/outbox?cursor=0`)).json()) as {
      orderedItems?: unknown[]
    }
    expect(page.orderedItems ?? []).toHaveLength(0)

    const object = await fetchAs2(`/users/${user}/feed/${post.id}`)
    expect(object.status).toBe(404)
  })

  test('paginates the outbox past the page size', async () => {
    const user = getTestUser()
    const activityId = await insertExercise(user)
    for (let i = 0; i < 21; i++) await sharePost(user, activityId)

    const page1 = (await (await fetchAs2(`/users/${user}/outbox?cursor=0`)).json()) as {
      orderedItems?: unknown[]
      next?: string
    }
    expect((page1.orderedItems ?? []).length).toBe(20)
    expect(page1.next).toBe(`${ORIGIN}/users/${user}/outbox?cursor=20`)

    const page2 = (await (await fetchAs2(`/users/${user}/outbox?cursor=20`)).json()) as {
      orderedItems?: unknown[]
      next?: string
    }
    expect((page2.orderedItems ?? []).length).toBe(1)
    expect(page2.next).toBeUndefined()
  })

  test('404s an outbox page with an out-of-range cursor (no DB error)', async () => {
    const user = getTestUser()
    const res = await fetchAs2(`/users/${user}/outbox?cursor=99999999999999999999`)
    expect(res.status).toBe(404)
  })

  test('404s a post object for a non-UUID id without touching the database', async () => {
    const user = getTestUser()
    const res = await fetchAs2(`/users/${user}/feed/not-a-uuid`)
    expect(res.status).toBe(404)
  })

  // The 410-Tombstone slice lives in an Express router mounted after the Fedify
  // integration; exercise the two together so the "dispatcher returns null →
  // @fedify/express next() → tombstone router" fall-through is covered.
  const buildFederatedApp = () => {
    const app = express()
    app.set('trust proxy', 'loopback')
    app.use(integrateFederation(fed, () => undefined))
    app.use(createFeedTombstoneRouter({ getTombstone: getFeedTombstone, origin: ORIGIN }))
    return app
  }

  const getObject = (app: express.Express, path: string) =>
    supertest(app).get(path).set('Accept', 'application/activity+json')

  /**
   * The actor-URL negotiation end to end: Fedify answers the request first and
   * only next()s what it won't serve, so both halves are only observable
   * through the same mount order production uses.
   */
  const buildActorApp = (users: string[]) => {
    const app = express()
    app.set('trust proxy', 'loopback')
    app.use(createActorAcceptNormalizer())
    app.use(integrateFederation(fed, () => undefined))
    app.use(createFeedTombstoneRouter({ getTombstone: getFeedTombstone, origin: ORIGIN }))
    app.use(
      createActorHtmlRouter({
        origin: ORIGIN,
        userExists: async (username) => users.includes(username),
      }),
    )
    return app
  }

  test('a browser navigation to an actor URL redirects to the profile page', async () => {
    const user = getTestUser()
    const res = await supertest(buildActorApp([user]))
      .get(`/users/${user}`)
      .set('Accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8')
    expect(res.status).toBe(302)
    expect(res.headers.location).toBe(`${ORIGIN}/u/${user}`)
  })

  test('a wildcard or absent Accept on an actor URL gets the actor document', async () => {
    const user = getTestUser()
    for (const accept of ['*/*', '']) {
      const res = await supertest(buildActorApp([user]))
        .get(`/users/${user}`)
        .set('Accept', accept)
        .buffer(true)
        .parse((response, done) => {
          let body = ''
          response.on('data', (chunk: Buffer) => (body += chunk.toString()))
          response.on('end', () => done(null, body))
        })
      expect(res.status).toBe(200)
      expect(res.headers['content-type']).toMatch(/application\/activity\+json/)
      expect(res.headers.vary).toMatch(/Accept/)
      expect(JSON.parse(res.body as string)).toMatchObject({ id: `${ORIGIN}/users/${user}`, type: 'Person' })
    }
  })

  test('a wildcard Accept on an UNKNOWN actor is still a 404', async () => {
    const res = await supertest(buildActorApp([getTestUser()]))
      .get('/users/nosuchuser')
      .set('Accept', '*/*')
    expect(res.status).toBe(404)
  })

  test('an existing actor answers 406 when no representation is acceptable', async () => {
    const user = getTestUser()
    const res = await supertest(buildActorApp([user]))
      .get(`/users/${user}`)
      .set('Accept', 'image/png')
    expect(res.status).toBe(406)
  })

  test('a browser opening a public post id redirects to its permalink page (#1406)', async () => {
    const user = getTestUser()
    const post = await sharePost(user, await insertExercise(user))
    const res = await supertest(buildActorApp([user]))
      .get(`/users/${user}/feed/${post.id}`)
      .set('Accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8')
    expect(res.status).toBe(302)
    expect(res.headers.location).toBe(`${ORIGIN}/u/${user}/posts/${post.id}`)
  })

  test('a wildcard Accept on a post id gets the Note', async () => {
    const user = getTestUser()
    const post = await sharePost(user, await insertExercise(user))
    const res = await supertest(buildActorApp([user]))
      .get(`/users/${user}/feed/${post.id}`)
      .set('Accept', '*/*')
      .buffer(true)
      .parse((response, done) => {
        let body = ''
        response.on('data', (chunk: Buffer) => (body += chunk.toString()))
        response.on('end', () => done(null, body))
      })
    expect(res.status).toBe(200)
    const note = JSON.parse(res.body as string)
    expect(note.id).toBe(`${ORIGIN}/users/${user}/feed/${post.id}`)
    expect(note.type).toContain('Note')
  })

  test('a browser opening a followers-only post id is redirected; a machine client still gets 404 (#1418)', async () => {
    const user = getTestUser()
    const post = await sharePost(user, await insertExercise(user), { visibility: 'followers' })
    const app = buildActorApp([user])
    const html = await supertest(app).get(`/users/${user}/feed/${post.id}`).set('Accept', 'text/html')
    expect(html.status).toBe(302)
    expect(html.headers.location).toBe(`${ORIGIN}/u/${user}/posts/${post.id}`)
    expect(html.headers.vary).toMatch(/Accept/)
    expect((await getObject(app, `/users/${user}/feed/${post.id}`)).status).toBe(404)
  })

  test('a browser opening a deleted post id is redirected; a machine client still gets the 410 (#1418)', async () => {
    const user = getTestUser()
    const post = await sharePost(user, await insertExercise(user))
    await deleteFeedPostWithQuotes(user, post.id)
    const app = buildActorApp([user])
    const html = await supertest(app).get(`/users/${user}/feed/${post.id}`).set('Accept', 'text/html')
    expect(html.status).toBe(302)
    expect(html.headers.location).toBe(`${ORIGIN}/u/${user}/posts/${post.id}`)
    const gone = await getObject(app, `/users/${user}/feed/${post.id}`)
    expect(gone.status).toBe(410)
    expect(gone.body.type).toBe('Tombstone')
  })

  test('a browser opening a post id of an UNKNOWN actor is not redirected', async () => {
    const res = await supertest(buildActorApp([getTestUser()]))
      .get('/users/nosuchuser/feed/11111111-1111-4111-8111-111111111111')
      .set('Accept', 'text/html')
    expect(res.status).toBe(404)
  })

  test('a browser navigation to an UNKNOWN actor is not redirected either', async () => {
    const res = await supertest(buildActorApp([getTestUser()]))
      .get('/users/nosuchuser')
      .set('Accept', 'text/html')
    expect(res.status).not.toBe(302)
  })

  test('serves a 410 Tombstone after a public post is deleted (Fedify falls through)', async () => {
    const user = getTestUser()
    const activityId = await insertExercise(user)
    const post = await sharePost(user, activityId)
    const app = buildFederatedApp()

    // Live: the object dispatcher serves the Note (200).
    const live = await getObject(app, `/users/${user}/feed/${post.id}`)
    expect(live.status).toBe(200)

    // Unshare, then the same id returns 410 Gone with a Tombstone at the same id.
    await deleteFeedPostWithQuotes(user, post.id)
    const gone = await getObject(app, `/users/${user}/feed/${post.id}`)
    expect(gone.status).toBe(410)
    expect(gone.type).toBe('application/activity+json')
    expect(gone.body.type).toBe('Tombstone')
    expect(gone.body.id).toBe(`${ORIGIN}/users/${user}/feed/${post.id}`)
  })

  test('serves a 410 Tombstone after a public article is deleted (#937)', async () => {
    const user = getTestUser()
    const post = await createArticlePost(user, {
      article: { blocks: [{ markdown: 'Gone soon.', type: 'prose' }], title: 'Ephemeral' },
      visibility: 'public',
    })
    const app = buildFederatedApp()
    // An article's Note is served at the standard post object id.
    const notePath = `/users/${user}/feed/${post.id}`

    // Live: the object dispatcher serves the article as a Note (200).
    const live = await getObject(app, notePath)
    expect(live.status).toBe(200)
    expect(live.body.type).toBe('Note')

    // Unshare, then the same id returns 410 Gone with a Tombstone.
    await deleteFeedPostWithQuotes(user, post.id)
    const gone = await getObject(app, notePath)
    expect(gone.status).toBe(410)
    expect(gone.body.type).toBe('Tombstone')
    expect(gone.body.id).toBe(`${ORIGIN}/users/${user}/feed/${post.id}`)
  })

  test('a deleted followers-only object stays 404 (no public tombstone)', async () => {
    const user = getTestUser()
    const activityId = await insertExercise(user)
    const post = await sharePost(user, activityId, { visibility: 'followers' })
    const app = buildFederatedApp()

    await deleteFeedPostWithQuotes(user, post.id)
    expect(await getFeedTombstone(user, post.id)).toBeNull()
    const res = await getObject(app, `/users/${user}/feed/${post.id}`)
    expect(res.status).toBe(404)
  })

  /**
   * Inbound paths that write a BYLINE from a sending actor (#1103, #1057). Each
   * activity carries an inlined `Person` claiming to be someone else under
   * Alice's real id — nothing may be read off it; the snapshot must come from
   * whatever her id actually serves (`inboxContext`'s stub loader).
   */
  describe('inbound actor presentation is never read off the activity', () => {
    const ALICE = 'https://mastodon.example/users/alice'
    /** Alice's id, wearing somebody else's name and username. */
    const forgedAlice = () =>
      new Person({
        id: new URL(ALICE),
        inbox: new URL(`${ALICE}/inbox`),
        name: 'Site Admin',
        preferredUsername: 'admin',
      })
    const aliceServes = (name = 'Alice') => ({ [ALICE]: actorDocument(ALICE, 'alice', name) })

    const followUs = (user: string) =>
      new Follow({
        actor: forgedAlice(),
        id: new URL(`${ALICE}#follows/1`),
        object: new URL(`${ORIGIN}/users/${user}`),
      })

    /** A stranger's reply to one of the owner's posts (the #1060 involvement branch). */
    const replyToOwnPost = (target: string) =>
      new Create({
        actor: forgedAlice(),
        id: new URL(`${ALICE}/statuses/5/activity`),
        object: new Note({
          attribution: new URL(ALICE),
          content: '<p>Nice run!</p>',
          id: new URL(`${ALICE}/statuses/5`),
          published: dateToTemporalInstant(new Date('2026-07-02T09:00:00Z')),
          replyTarget: new URL(target),
        }),
      })

    /** The reader's own post, as a reply target. */
    const ownPostUri = async (user: string) =>
      `${ORIGIN}/users/${user}/feed/${(await sharePost(user, await insertExercise(user))).id}`

    test('a Follow is recorded with the byline Alice’s own server serves', async () => {
      const user = getTestUser()
      // Manual approval, so the follow is recorded WITHOUT sending an Accept —
      // this test never touches the network.
      await upsertUserSettings(user, { manually_approve_followers: true })
      await handleInboundFollow(inboxContext(fed, ORIGIN, user, aliceServes()), followUs(user))

      const row = await getFeedFollowerByActor(user, ALICE)
      expect(row).toMatchObject({
        accepted: false,
        actor_uri: ALICE,
        display_name: 'Alice',
        handle: '@alice@mastodon.example',
      })
    })

    test('the follower’s actor document is fetched signed as the followed user (authorized fetch)', async () => {
      const user = getTestUser()
      await upsertUserSettings(user, { manually_approve_followers: true })
      const base = inboxContext(fed, ORIGIN, user, aliceServes())
      const identities: unknown[] = []
      const ctx = new Proxy(base, {
        get: (target, prop) =>
          prop === 'getDocumentLoader'
            ? async (identity: unknown) => {
                identities.push(identity)
                return stubDocumentLoader(aliceServes())
              }
            : (Reflect.get(target, prop) as unknown),
      })
      await handleInboundFollow(ctx, followUs(user))

      expect(identities).toEqual([{ identifier: user }])
      expect(await getFeedFollowerByActor(user, ALICE)).toMatchObject({ display_name: 'Alice' })
    })

    test('a Follow whose actor id serves nothing is still recorded, with no byline', async () => {
      const user = getTestUser()
      await upsertUserSettings(user, { manually_approve_followers: true })
      await handleInboundFollow(inboxContext(fed, ORIGIN, user), followUs(user))

      // The follow relationship is real and must not be lost — only the display
      // fields are unknown. The inbox is delivery addressing, not presentation.
      const row = await getFeedFollowerByActor(user, ALICE)
      expect(row).toMatchObject({
        actor_uri: ALICE,
        display_name: null,
        handle: null,
        inbox_uri: `${ALICE}/inbox`,
      })
    })

    test('a stranger’s reply is bylined from the served actor document', async () => {
      const user = getTestUser()
      const target = await ownPostUri(user)
      await handleInboundCreate(
        inboxContext(fed, ORIGIN, user, aliceServes()),
        replyToOwnPost(target),
        ORIGIN,
      )

      const entries = await listTimelineEntries(user, 10)
      expect(entries).toHaveLength(1)
      expect(entries[0]).toMatchObject({ display_name: 'Alice', handle: '@alice@mastodon.example' })
    })

    test('a stranger’s reply whose actor id serves nothing is dropped', async () => {
      const user = getTestUser()
      const target = await ownPostUri(user)
      // An anonymous stranger card is worse than no card: the branch exists to
      // show WHO replied.
      await handleInboundCreate(inboxContext(fed, ORIGIN, user), replyToOwnPost(target), ORIGIN)
      expect(await listTimelineEntries(user, 10)).toHaveLength(0)
    })

    /** A stranger's Note that only MENTIONS the owner (no reply target). */
    const mentioning = (actorUri: string) =>
      new Create({
        actor: forgedAlice(),
        id: new URL(`${ALICE}/statuses/7/activity`),
        object: new Note({
          attribution: new URL(ALICE),
          content: '<p>hi there</p>',
          id: new URL(`${ALICE}/statuses/7`),
          published: dateToTemporalInstant(new Date('2026-07-02T09:00:00Z')),
          tags: [new Mention({ href: new URL(actorUri), name: '@someone' })],
        }),
      })

    test('a stranger’s Mention of the owner is admitted', async () => {
      const user = getTestUser()
      await handleInboundCreate(
        inboxContext(fed, ORIGIN, user, aliceServes()),
        mentioning(`${ORIGIN}/users/${user}`),
        ORIGIN,
      )
      const entries = await listTimelineEntries(user, 10)
      expect(entries).toHaveLength(1)
      expect(entries[0].mentions_me).toBe(true)
    })

    test('a stranger’s Mention of SOMEBODY ELSE is dropped (no involvement)', async () => {
      const user = getTestUser()
      await handleInboundCreate(
        inboxContext(fed, ORIGIN, user, aliceServes()),
        mentioning('https://mastodon.example/users/bob'),
        ORIGIN,
      )
      expect(await listTimelineEntries(user, 10)).toHaveLength(0)
    })

    test('an involved stranger Note with no attributedTo is dropped before the actor fetch', async () => {
      const user = getTestUser()
      const target = await ownPostUri(user)
      // Same-host + signed, but claiming no author: the #1018 authority check.
      const unattributed = new Create({
        actor: forgedAlice(),
        id: new URL(`${ALICE}/statuses/8/activity`),
        object: new Note({
          content: '<p>Nice run!</p>',
          id: new URL(`${ALICE}/statuses/8`),
          published: dateToTemporalInstant(new Date('2026-07-02T09:00:00Z')),
          replyTarget: new URL(target),
        }),
      })
      await handleInboundCreate(inboxContext(fed, ORIGIN, user, aliceServes()), unattributed, ORIGIN)
      expect(await listTimelineEntries(user, 10)).toHaveLength(0)
    })

    test('the live “new post” ping is skipped for a reply the reader has hidden (#1062)', async () => {
      const user = getTestUser()
      // A followee's reply to a post nobody here holds: stored, but not shown
      // under the default setting — so it must not ping either.
      await upsertFeedFollowing(user, {
        actor_uri: ALICE,
        display_name: 'Alice',
        handle: '@alice@mastodon.example',
        inbox_uri: `${ALICE}/inbox`,
      })
      await markFeedFollowingAccepted(user, ALICE)
      const pinged: string[] = []
      await handleInboundCreate(
        inboxContext(fed, ORIGIN, user, aliceServes()),
        replyToOwnPost('https://elsewhere.example/notes/999'),
        ORIGIN,
        (recipient) => pinged.push(recipient),
      )
      expect(await listTimelineEntries(user, 10)).toHaveLength(1)
      expect(pinged).toEqual([])

      // A top-level post from the same followee does ping.
      await handleInboundCreate(
        inboxContext(fed, ORIGIN, user, aliceServes()),
        new Create({
          actor: forgedAlice(),
          id: new URL(`${ALICE}/statuses/9/activity`),
          object: new Note({
            attribution: new URL(ALICE),
            content: '<p>Ran a 5k</p>',
            id: new URL(`${ALICE}/statuses/9`),
            published: dateToTemporalInstant(new Date('2026-07-02T10:00:00Z')),
          }),
        }),
        ORIGIN,
        (recipient) => pinged.push(recipient),
      )
      expect(pinged).toEqual([user])
    })

    describe('central notifications', () => {
      const notificationsOf = async (user: string) =>
        (await listNotifications(user, { limit: 50 })).map(({ link, title, type }) => ({ link, title, type }))

      /** An inbox context whose outgoing deliveries go nowhere (the auto-Accept of a Follow). */
      const quietContext = (user: string) => {
        const base = inboxContext(fed, ORIGIN, user, aliceServes())
        return new Proxy(base, {
          get: (target, prop) =>
            prop === 'sendActivity' ? async () => undefined : (Reflect.get(target, prop) as unknown),
        })
      }

      const followAlice = async (user: string) => {
        await upsertFeedFollowing(user, {
          actor_uri: ALICE,
          display_name: 'Alice',
          handle: '@alice@mastodon.example',
          inbox_uri: `${ALICE}/inbox`,
        })
        await markFeedFollowingAccepted(user, ALICE)
      }

      const topLevelPost = (n: number) =>
        new Create({
          actor: forgedAlice(),
          id: new URL(`${ALICE}/statuses/${n}/activity`),
          object: new Note({
            attribution: new URL(ALICE),
            content: '<p>Ran a 5k</p>',
            id: new URL(`${ALICE}/statuses/${n}`),
            published: dateToTemporalInstant(new Date('2026-07-02T10:00:00Z')),
          }),
        })

      test('manual approval: a Follow raises one follow request, and no new-follower', async () => {
        const user = getTestUser()
        await upsertUserSettings(user, { manually_approve_followers: true })
        await handleInboundFollow(inboxContext(fed, ORIGIN, user, aliceServes()), followUs(user))
        await handleInboundFollow(inboxContext(fed, ORIGIN, user, aliceServes()), followUs(user))
        expect(await notificationsOf(user)).toEqual([
          { link: '/feed', title: 'Alice wants to follow you', type: 'feed_follow_request' },
        ])
      })

      test('an auto-accepted Follow raises one new-follower, and its redelivery nothing more', async () => {
        const user = getTestUser()
        await handleInboundFollow(quietContext(user), followUs(user))
        await handleInboundFollow(quietContext(user), followUs(user))
        expect(await notificationsOf(user)).toEqual([
          { link: '/feed', title: 'Alice started following you', type: 'feed_new_follower' },
        ])
      })

      const acceptOf = (user: string) =>
        new Accept({
          actor: new URL(ALICE),
          object: new Follow({
            actor: new URL(`${ORIGIN}/users/${user}`),
            id: new URL(`${ORIGIN}/users/${user}#follows/1`),
            object: new URL(ALICE),
          }),
        })
      const pendingFollowOfAlice = (user: string) =>
        upsertFeedFollowing(user, {
          actor_uri: ALICE,
          display_name: 'Alice',
          handle: '@alice@mastodon.example',
          inbox_uri: `${ALICE}/inbox`,
        })

      test('an instant Accept of our follow raises nothing', async () => {
        const user = getTestUser()
        await pendingFollowOfAlice(user)
        await handleInboundAccept(inboxContext(fed, ORIGIN, user), acceptOf(user))
        expect((await getFeedFollowingByActor(user, ALICE))?.accepted).toBe(true)
        expect(await notificationsOf(user)).toEqual([])
      })

      test('an Accept of a follow that waited raises one follow-accepted', async () => {
        const user = getTestUser()
        await pendingFollowOfAlice(user)
        await query(user, `UPDATE feed_following SET created_at = NOW() - INTERVAL '1 hour'`)
        await handleInboundAccept(inboxContext(fed, ORIGIN, user), acceptOf(user))
        await handleInboundAccept(inboxContext(fed, ORIGIN, user), acceptOf(user))
        expect(await notificationsOf(user)).toEqual([
          { link: '/feed', title: 'Alice accepted your follow request', type: 'feed_follow_accepted' },
        ])
      })

      test('a stranger’s reply to my post raises one reply linking to that post', async () => {
        const user = getTestUser()
        const target = await ownPostUri(user)
        const ctx = inboxContext(fed, ORIGIN, user, aliceServes())
        await handleInboundCreate(ctx, replyToOwnPost(target), ORIGIN)
        await handleInboundCreate(ctx, replyToOwnPost(target), ORIGIN)
        expect(await notificationsOf(user)).toEqual([
          {
            link: `/u/${user}/posts/${target.split('/').pop()}`,
            title: 'Alice replied to your post',
            type: 'feed_reply',
          },
        ])
      })

      test('a stranger’s Mention raises a mention', async () => {
        const user = getTestUser()
        await handleInboundCreate(
          inboxContext(fed, ORIGIN, user, aliceServes()),
          mentioning(`${ORIGIN}/users/${user}`),
          ORIGIN,
        )
        expect(await notificationsOf(user)).toEqual([
          { link: '/feed', title: 'Alice mentioned you', type: 'feed_mention' },
        ])
      })

      test('a followee’s top-level post raises one new-post; an Update of it nothing more', async () => {
        const user = getTestUser()
        await followAlice(user)
        const ctx = inboxContext(fed, ORIGIN, user, aliceServes())
        await handleInboundCreate(ctx, topLevelPost(9), ORIGIN)
        const note = await topLevelPost(9).getObject()
        await handleInboundUpdate(
          ctx,
          new Update({ actor: forgedAlice(), id: new URL(`${ALICE}/statuses/9#update`), object: note }),
          ORIGIN,
        )
        expect(await notificationsOf(user)).toEqual([
          { link: '/feed', title: 'Alice posted', type: 'feed_post' },
        ])
      })

      test('with the bell off, no new-post, but a reply to my post still notifies', async () => {
        const user = getTestUser()
        await followAlice(user)
        const following = await getFeedFollowingByActor(user, ALICE)
        await updateFeedFollowingNotify(user, following!.id, false)
        const ctx = inboxContext(fed, ORIGIN, user, aliceServes())
        await handleInboundCreate(ctx, topLevelPost(9), ORIGIN)
        await handleInboundCreate(ctx, replyToOwnPost(await ownPostUri(user)), ORIGIN)
        expect((await notificationsOf(user)).map((n) => n.type)).toEqual(['feed_reply'])
      })

      test('a followee’s reply the reader has hidden raises no new-post', async () => {
        const user = getTestUser()
        await followAlice(user)
        await handleInboundCreate(
          inboxContext(fed, ORIGIN, user, aliceServes()),
          replyToOwnPost('https://elsewhere.example/notes/999'),
          ORIGIN,
        )
        expect(await notificationsOf(user)).toEqual([])
      })

      test('the on-follow backfill raises nothing', async () => {
        const user = getTestUser()
        await followAlice(user)
        const followee = await getFeedFollowingByActor(user, ALICE)
        const note = await topLevelPost(9).getObject()
        expect(note).toBeInstanceOf(Note)
        await ingestNoteForRecipient(user, note as Note, followee!, async () => null, ORIGIN)
        expect(await listTimelineEntries(user, 10)).toHaveLength(1)
        expect(await notificationsOf(user)).toEqual([])
      })

      test('two followed tags carding one Note before the fold raise one new-post', async () => {
        const user = getTestUser()
        const note = await topLevelPost(9).getObject()
        const author = {
          actor_uri: ALICE,
          avatar_url: null,
          display_name: 'Alice',
          handle: '@alice@mastodon.example',
        }
        await Promise.all(
          ['running', 'trail'].map((tag) =>
            ingestNoteForRecipient(user, note as Note, author, async () => null, ORIGIN, {
              boost: {
                actor_uri: `https://tags.example/user/${tag}`,
                announce_uri: `https://tags.example/user/${tag}/announces/1`,
                display_name: `#${tag}`,
                handle: `@${tag}@tags.example`,
                published_at: new Date('2026-07-02T10:00:00Z'),
                tag,
              },
              notify: { source: { notify_on_post: true, tag } },
            }),
          ),
        )
        expect(await listTimelineEntries(user, 10)).toHaveLength(2)
        expect((await notificationsOf(user)).map((n) => n.type)).toEqual(['feed_post'])
      })
    })

    /** Every cached copy of Alice: as followee, follower, post author and booster. */
    const cacheAlice = async (user: string) => {
      await upsertFeedFollowing(user, {
        actor_uri: ALICE,
        display_name: 'Alice',
        handle: '@alice@mastodon.example',
        inbox_uri: `${ALICE}/inbox`,
      })
      await markFeedFollowingAccepted(user, ALICE)
      await upsertFeedFollower(user, {
        accepted: true,
        actor_uri: ALICE,
        display_name: 'Alice',
        handle: '@alice@mastodon.example',
        inbox_uri: `${ALICE}/inbox`,
      })
      await upsertTimelineEntry(user, {
        actor_uri: ALICE,
        content: '<p>Alice’s post</p>',
        display_name: 'Alice',
        handle: '@alice@mastodon.example',
        object_uri: `${ALICE}/statuses/1`,
        published_at: new Date('2026-07-01T10:00:00Z'),
      })
      await upsertTimelineEntry(user, {
        actor_uri: 'https://third.example/users/carol',
        boost_of_uri: 'https://third.example/notes/1',
        boosted_by_actor_uri: ALICE,
        boosted_by_display_name: 'Alice',
        boosted_by_handle: '@alice@mastodon.example',
        content: '<p>Carol’s post</p>',
        object_uri: `${ALICE}/statuses/2/activity`,
        published_at: new Date('2026-07-01T11:00:00Z'),
      })
    }

    /** An `Update{Person}` from `actor`, embedding a claim we must never believe. */
    const actorUpdate = (actor: string, embeddedId: string) =>
      new Update({
        actor: new URL(actor),
        id: new URL(`${actor}#updates/1`),
        object: new Person({
          id: new URL(embeddedId),
          name: 'Impostor',
          preferredUsername: 'impostor',
        }),
      })

    test('an Update{Person} refreshes every cached copy of that actor (#1057)', async () => {
      const user = getTestUser()
      await cacheAlice(user)

      await handleInboundUpdate(
        inboxContext(fed, ORIGIN, user, aliceServes('Alice Renamed')),
        actorUpdate(ALICE, ALICE),
        ORIGIN,
      )

      expect((await getFeedFollowingByActor(user, ALICE))?.display_name).toBe('Alice Renamed')
      expect((await getFeedFollowerByActor(user, ALICE))?.display_name).toBe('Alice Renamed')
      const entries = await listTimelineEntries(user, 10)
      expect(entries.find((e) => e.actor_uri === ALICE)?.display_name).toBe('Alice Renamed')
      // The "🔄 X boosted" line is a cached copy of the same actor.
      expect(entries.find((e) => e.boosted_by_actor_uri === ALICE)?.boosted_by_display_name).toBe(
        'Alice Renamed',
      )
    })

    test('an Update{Person} describing a DIFFERENT actor than the signer is ignored', async () => {
      const user = getTestUser()
      await cacheAlice(user)

      // Mallory signs an Update of Alice's profile: the same-actor rule drops it
      // (and it is no Note either, so nothing is ingested).
      await handleInboundUpdate(
        inboxContext(fed, ORIGIN, user, aliceServes('Alice Renamed')),
        actorUpdate('https://evil.example/users/mallory', ALICE),
        ORIGIN,
      )

      expect((await getFeedFollowingByActor(user, ALICE))?.display_name).toBe('Alice')
    })
  })

  test('buildFeedUpdate wraps the post Note in an Update at the canonical object id', async () => {
    const user = getTestUser()
    const activityId = await insertExercise(user)
    const post = await sharePost(user, activityId)

    const ctx = await fed.createContext(new URL(ORIGIN))
    const update = await buildFeedUpdate(
      ctx,
      user,
      post,
      {
        activity_type: 'exercise',
        end_time: new Date('2026-07-01T07:11:00Z'),
        start_time: new Date('2026-07-01T06:30:00Z'),
        title: 'Morning run',
      },
      `${ORIGIN}/api`,
    )

    const noteId = `${ORIGIN}/users/${user}/feed/${post.id}`
    expect(update.id?.href).toBe(`${noteId}#update-${post.updated_at.getTime()}`)
    const object = await update.getObject()
    expect(object).toBeInstanceOf(Note)
    expect(object?.id?.href).toBe(noteId)
    expect((object as Note).updated?.epochMilliseconds).toBe(post.updated_at.getTime())
  })
})
