import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

/**
 * Integration tests for the shared feed service: resolving a stored feed post's
 * activity to its *merged span* (the window the detail view + share dialog show),
 * and serialising an enriched feed post. Backed by a real DB so the merge
 * (`resolveActivityWindow` → `getOverlappingActivities`) actually runs.
 */
import { deleteActivity, getActivityById, insertActivity } from '../db/activities/index.ts'
import { query } from '../db/connection.ts'
import { upsertFeedPostReaction } from '../db/feed-reactions.ts'
import {
  createAppPost,
  createFeedPost,
  createReplyPost,
  createTextPost,
  type FeedPostInput,
  updateFeedPost,
} from '../db/feed.ts'
import { insertLocations } from '../db/locations.ts'
import { insertTimeSeries } from '../db/time-series.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { resolveStructuredContent } from './feed-structured.ts'
import {
  expandFeedActivityWindow,
  feedActivityHeadline,
  getFeedPage,
  getOwnFeedPost,
  previewActivityShare,
  resolveFeedActivity,
  serializeFeedPost,
} from './feed.ts'
import { updateActivity } from './mutations.ts'

const CONTAINER_TIMEOUT = 120_000

// Two overlapping same-type activities merge into one 08:00–09:00 span; the
// anchor's own window is only 08:00–08:40.
const ANCHOR_START = new Date('2026-07-01T08:00:00Z')
const ANCHOR_END = new Date('2026-07-01T08:40:00Z')
const OTHER_START = new Date('2026-07-01T08:20:00Z')
const MERGED_END = new Date('2026-07-01T09:00:00Z')

const insertAnchor = (user: string): Promise<string> =>
  insertActivity(user, {
    activity_type: 'exercise',
    end_time: ANCHOR_END,
    source: 'garmin',
    start_time: ANCHOR_START,
    title: 'Merged run',
  })

const insertOverlap = (user: string): Promise<string> =>
  insertActivity(user, {
    activity_type: 'exercise',
    end_time: MERGED_END,
    source: 'strava',
    start_time: OTHER_START,
    title: 'Second half',
  })

const postInput = (activityId: string | null, overrides: Partial<FeedPostInput> = {}): FeedPostInput => ({
  activity_id: activityId,
  include_chart: false,
  include_map: false,
  included_metrics: ['duration'],
  series_metrics: [],
  visibility: 'public',
  ...overrides,
})

describe('feed service', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  describe('resolveFeedActivity', () => {
    test('expands a merged anchor to the full merged span (#881)', async () => {
      const user = getTestUser()
      const anchorId = await insertAnchor(user)
      await insertOverlap(user)

      const resolved = await resolveFeedActivity(user, anchorId)
      expect(resolved?.start_time.toISOString()).toBe(ANCHOR_START.toISOString())
      expect(resolved?.end_time?.toISOString()).toBe(MERGED_END.toISOString())
      expect(resolved?.title).toBe('Merged run')
      expect(resolved?.activity_type).toBe('exercise')
    })

    test('passes a lone (non-overlapping) activity through with its own window', async () => {
      const user = getTestUser()
      const anchorId = await insertAnchor(user) // no overlapping activity

      const resolved = await resolveFeedActivity(user, anchorId)
      expect(resolved?.start_time.toISOString()).toBe(ANCHOR_START.toISOString())
      expect(resolved?.end_time?.toISOString()).toBe(ANCHOR_END.toISOString())
    })

    test('headlines a synced anchor with the title of the override that replaced it', async () => {
      const user = getTestUser()
      const anchorId = await insertActivity(user, {
        activity_type: 'yoga',
        end_time: ANCHOR_END,
        external_id: 'garmin-yoga-1',
        source: 'garmin',
        start_time: ANCHOR_START,
        title: 'Yoga',
      })
      expect((await updateActivity(user, anchorId, { title: 'Heart-Opening Yin Yoga' })).success).toBe(true)

      const resolved = await resolveFeedActivity(user, anchorId)
      expect(resolved?.title).toBe('Heart-Opening Yin Yoga')
    })

    test('returns null for a missing/deleted activity', async () => {
      const user = getTestUser()
      const anchorId = await insertAnchor(user)
      await deleteActivity(user, anchorId)
      expect(await resolveFeedActivity(user, anchorId)).toBeNull()
      expect(await resolveFeedActivity(user, '00000000-0000-0000-0000-000000000000')).toBeNull()
    })
  })

  describe('feedActivityHeadline', () => {
    test("is the title, the override's title for a replaced row, else the activity type", async () => {
      const user = getTestUser()
      expect(await feedActivityHeadline(user, await insertAnchor(user))).toBe('Merged run')

      const syncedId = await insertActivity(user, {
        activity_type: 'yoga',
        end_time: ANCHOR_END,
        external_id: 'garmin-yoga-2',
        source: 'garmin',
        start_time: ANCHOR_START,
        title: 'Yoga',
      })
      expect((await updateActivity(user, syncedId, { title: 'Yin Yoga' })).success).toBe(true)
      expect(await feedActivityHeadline(user, syncedId)).toBe('Yin Yoga')

      const untitledId = await insertActivity(user, {
        activity_type: 'running',
        end_time: new Date('2026-07-02T08:30:00Z'),
        source: 'strava',
        start_time: new Date('2026-07-02T08:00:00Z'),
      })
      expect(await feedActivityHeadline(user, untitledId)).toBe('Running activity')
    })

    test('is null for a missing activity', async () => {
      expect(await feedActivityHeadline(getTestUser(), '00000000-0000-0000-0000-000000000000')).toBeNull()
    })
  })

  describe('expandFeedActivityWindow', () => {
    test('expands an in-hand activity to its merged span', async () => {
      const user = getTestUser()
      const anchorId = await insertAnchor(user)
      await insertOverlap(user)

      // Simulate the share path (activity already loaded for its 404 check).
      const anchor = {
        activity_type: 'exercise' as const,
        end_time: ANCHOR_END,
        id: anchorId,
        source: 'garmin' as const,
        start_time: ANCHOR_START,
        title: 'Merged run',
      }
      const resolved = await expandFeedActivityWindow(user, anchor)
      expect(resolved.end_time?.toISOString()).toBe(MERGED_END.toISOString())
    })
  })

  describe('serializeFeedPost', () => {
    test('enriches a post with the activity title, type, and merged window (#891)', async () => {
      const user = getTestUser()
      const anchorId = await insertAnchor(user)
      await insertOverlap(user)
      const post = await createFeedPost(user, postInput(anchorId))

      const dto = await serializeFeedPost(user, post)
      expect(dto.activity_id).toBe(anchorId)
      expect(dto.activity_title).toBe('Merged run')
      expect(dto.activity_type).toBe('exercise')
      expect(dto.activity_start_time).toBe(ANCHOR_START.toISOString())
      expect(dto.activity_end_time).toBe(MERGED_END.toISOString())
      // Rendered `content` HTML (as federated) with the title headline.
      expect(dto.content).toContain('<strong>Merged run</strong>')
      // The activity-date line is part of the federated content.
      expect(dto.content).toMatch(/<p>\w{3}, \d+ \w{3} \d{4}/)
      // Typed resolved scalars back the web's native stat grid.
      expect(dto.metrics).toEqual([expect.objectContaining({ key: 'duration', value: expect.any(Number) })])
      expect(dto.included_metrics).toEqual(['duration'])
      expect(dto.visibility).toBe('public')
    })

    test('carries the personal message into the DTO and the federated content (#995)', async () => {
      const user = getTestUser()
      const anchorId = await insertAnchor(user)
      const post = await createFeedPost(user, {
        ...postInput(anchorId),
        message: 'So wonderful\nsense of freedom!',
      })

      const dto = await serializeFeedPost(user, post)
      expect(dto.message).toBe('So wonderful\nsense of freedom!')
      expect(dto.content).toContain('<p>So wonderful<br>sense of freedom!</p>')
    })

    test('a text post answers its text as linked, escaped HTML', async () => {
      const user = getTestUser()
      const post = await createTextPost(user, {
        message: 'A <b> #tag\nhttps://example.org',
        tags: ['tag'],
        visibility: 'public',
      })
      const dto = await serializeFeedPost(user, post, { webHost: 'https://aurboda.example' })
      expect(dto).toMatchObject({ kind: 'text', message: 'A <b> #tag\nhttps://example.org' })
      expect(dto.content).toBe(
        `<p>A &lt;b&gt; <a href="https://aurboda.example/u/${user}?tag=tag" class="mention hashtag" rel="tag">#<span>tag</span></a>` +
          '<br><a href="https://example.org" rel="nofollow noopener noreferrer" target="_blank">https://example.org</a></p>',
      )
      expect(dto.structured).toBeUndefined()
    })

    test('a reply has a `content` only when a connected app made it, its plain text', async () => {
      const user = getTestUser()
      const input = {
        in_reply_to_actor_uri: 'https://mastodon.example/users/bo',
        in_reply_to_handle: '@bo@mastodon.example',
        in_reply_to_uri: 'https://mastodon.example/notes/1',
        message: '**Yes** #Tag',
        tags: ['tag'],
        visibility: 'public' as const,
      }
      const byHand = await serializeFeedPost(user, await createReplyPost(user, input))
      expect(byHand.content).toBeUndefined()

      const { record } = await createAppPost(user, { ...input, app_client_id: 'aur_app', kind: 'reply' })
      const byApp = await serializeFeedPost(user, record, { webHost: 'https://aurboda.example' })
      expect(byApp.content).toBe(
        `<p>**Yes** <a href="https://aurboda.example/u/${user}?tag=tag" class="mention hashtag" rel="tag">#<span>Tag</span></a></p>`,
      )
      expect(byApp).not.toHaveProperty('app_client_id')
    })

    test('includeStructured attaches the peer-identical structured payload (#1008)', async () => {
      const user = getTestUser()
      const anchorId = await insertAnchor(user)
      const post = await createFeedPost(user, { ...postInput(anchorId), message: 'Native!' })

      // Default: no structured payload (public profile / MCP weight).
      const plain = await serializeFeedPost(user, post)
      expect(plain.structured).toBeUndefined()

      const dto = await serializeFeedPost(user, post, { includeStructured: true })
      expect(dto.structured?.kind).toBe('activity')
      if (dto.structured?.kind !== 'activity') throw new Error('expected an activity payload')
      expect(dto.structured.activityType).toBe('exercise')
      expect(dto.structured.message).toBe('Native!')
      expect(dto.structured.startTime).toBe(ANCHOR_START.toISOString())
      // Same typed scalars as the flat `metrics` field — one resolution feeds both.
      expect(dto.structured.metrics).toEqual(dto.metrics)
      // No series opted in → empty, never undefined.
      expect(dto.structured.series).toEqual([])
    })

    test('structured payload matches the public structured endpoint exactly, series and route included (#1001 parity)', async () => {
      const user = getTestUser()
      const anchorId = await insertAnchor(user)
      // Real data behind both the opted-in series and the route.
      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'garmin', time: new Date('2026-07-01T08:05:00Z'), value: 140 },
        { metric: 'heart_rate', source: 'garmin', time: new Date('2026-07-01T08:10:00Z'), value: 150 },
        { metric: 'heart_rate', source: 'garmin', time: new Date('2026-07-01T08:15:00Z'), value: 145 },
      ])
      await insertLocations(user, [
        { lat: 59.33, lon: 18.06, source: 'garmin', time: new Date('2026-07-01T08:05:00Z') },
        { lat: 59.34, lon: 18.07, source: 'garmin', time: new Date('2026-07-01T08:15:00Z') },
      ])
      const post = await createFeedPost(user, {
        ...postInput(anchorId, { include_map: true }),
        series_metrics: ['heart_rate'],
      })

      const dto = await serializeFeedPost(user, post, { includeStructured: true })
      if (dto.structured?.kind !== 'activity') throw new Error('expected an activity payload')
      // The opted-in series actually resolves (not just the empty-series case).
      expect(dto.structured.series).toEqual([
        expect.objectContaining({ metric: 'heartRate', samples: expect.any(Array) }),
      ])
      expect(dto.structured.series[0]?.samples.length).toBeGreaterThan(0)
      // The route rides along under the include_map opt-in, endpoints intact.
      expect(dto.structured.route).toEqual([
        { lat: 59.33, lon: 18.06, t: '2026-07-01T08:05:00.000Z' },
        { lat: 59.34, lon: 18.07, t: '2026-07-01T08:15:00.000Z' },
      ])
      // The owner's payload IS the peer payload — same assembly, byte for byte.
      expect(dto.structured).toEqual(await resolveStructuredContent(user, post))
    })

    test('omits the route when the post does not attach the route map', async () => {
      const user = getTestUser()
      const anchorId = await insertAnchor(user)
      await insertLocations(user, [
        { lat: 59.33, lon: 18.06, source: 'garmin', time: new Date('2026-07-01T08:05:00Z') },
        { lat: 59.34, lon: 18.07, source: 'garmin', time: new Date('2026-07-01T08:15:00Z') },
      ])
      const post = await createFeedPost(user, postInput(anchorId, { include_map: false }))

      const dto = await serializeFeedPost(user, post, { includeStructured: true })
      if (dto.structured?.kind !== 'activity') throw new Error('expected an activity payload')
      expect(dto.structured.route).toBeUndefined()
      expect(await resolveStructuredContent(user, post)).toEqual(dto.structured)
    })

    test('omits activity fields for a non-activity post', async () => {
      const user = getTestUser()
      const post = await createFeedPost(user, postInput(null))
      const dto = await serializeFeedPost(user, post)
      expect(dto.activity_id).toBeNull()
      expect(dto.activity_title).toBeUndefined()
      expect(dto.activity_start_time).toBeUndefined()
    })

    test('omits activity fields when the shared activity was deleted', async () => {
      const user = getTestUser()
      const anchorId = await insertAnchor(user)
      const post = await createFeedPost(user, postInput(anchorId))
      await deleteActivity(user, anchorId)

      const dto = await serializeFeedPost(user, post)
      expect(dto.activity_id).toBe(anchorId)
      expect(dto.activity_title).toBeUndefined()
      expect(dto.activity_start_time).toBeUndefined()
    })
  })

  describe('getFeedPage', () => {
    test('pages newest-first with an opaque cursor; null on the last page (#1012)', async () => {
      const user = getTestUser()
      const ids: string[] = []
      for (let i = 0; i < 3; i++) ids.push((await createFeedPost(user, postInput(null))).id)

      const page1 = await getFeedPage(user, 2, undefined)
      expect(page1.posts.map((p) => p.id)).toEqual([ids[2], ids[1]])
      expect(page1.next_cursor).not.toBeNull()

      const page2 = await getFeedPage(user, 2, page1.next_cursor ?? undefined)
      expect(page2.posts.map((p) => p.id)).toEqual([ids[0]])
      expect(page2.next_cursor).toBeNull()
    })

    test('an exactly-full page carries no cursor (nothing follows it)', async () => {
      const user = getTestUser()
      await createFeedPost(user, postInput(null))
      await createFeedPost(user, postInput(null))

      const page1 = await getFeedPage(user, 2, undefined)
      expect(page1.posts).toHaveLength(2)
      // 2 rows for limit 2: no extra row was fetched, so no next page.
      expect(page1.next_cursor).toBeNull()
    })

    test('walks past posts sharing a millisecond instead of dropping one (#1025)', async () => {
      const user = getTestUser()
      const a = await createFeedPost(user, postInput(null))
      const b = await createFeedPost(user, postInput(null))
      await query(user, 'UPDATE feed_posts SET created_at = $1::timestamptz WHERE id = $2', [
        '2026-08-20 09:00:00.500700+00',
        a.id,
      ])
      await query(user, 'UPDATE feed_posts SET created_at = $1::timestamptz WHERE id = $2', [
        '2026-08-20 09:00:00.500200+00',
        b.id,
      ])

      const page1 = await getFeedPage(user, 1, undefined)
      expect(page1.posts.map((p) => p.id)).toEqual([a.id])
      const page2 = await getFeedPage(user, 1, page1.next_cursor ?? undefined)
      // With a ms-truncated cursor `b` fell into the gap and no page ever showed it.
      expect(page2.posts.map((p) => p.id)).toEqual([b.id])
    })

    test('a malformed cursor falls back to the first page (never a 500)', async () => {
      const user = getTestUser()
      const post = await createFeedPost(user, postInput(null))
      const page = await getFeedPage(user, 10, 'garbage-cursor')
      expect(page.posts.map((p) => p.id)).toEqual([post.id])
    })

    test('a hashtag account’s boost is not counted in boost_count', async () => {
      const user = getTestUser()
      const onlyTag = await createFeedPost(user, postInput(null))
      const both = await createFeedPost(user, postInput(null))
      const tagBoost = (postId: string) =>
        upsertFeedPostReaction(user, {
          actor_uri: 'https://tags.pub/user/running',
          kind: 'announce',
          post_id: postId,
        })
      await tagBoost(onlyTag.id)
      await tagBoost(both.id)
      await upsertFeedPostReaction(user, {
        actor_uri: 'https://mastodon.example/users/alice',
        kind: 'announce',
        post_id: both.id,
      })

      const boosts = (posts: { id: string; boost_count?: number }[]) =>
        Object.fromEntries(posts.map((p) => [p.id, p.boost_count]))
      expect(boosts((await getFeedPage(user, 10, undefined)).posts)).toEqual({
        [both.id]: 1,
        [onlyTag.id]: 0,
      })
      expect(
        boosts((await getFeedPage(user, 10, undefined, { tagActorHost: 'tags.example' })).posts),
      ).toEqual({ [both.id]: 2, [onlyTag.id]: 1 })
    })
  })

  describe('getOwnFeedPost', () => {
    test('null for a post the user does not have', async () => {
      expect(await getOwnFeedPost(getTestUser(), '00000000-0000-4000-8000-000000000000')).toBeNull()
    })

    test('a followers post comes back exactly as its getFeedPage entry, counts included', async () => {
      const user = getTestUser()
      const post = await createFeedPost(user, postInput(null, { visibility: 'followers' }))
      await upsertFeedPostReaction(user, {
        actor_uri: 'https://mastodon.example/users/alice',
        kind: 'like',
        post_id: post.id,
      })
      await upsertFeedPostReaction(user, {
        actor_uri: 'https://mastodon.example/users/alice',
        kind: 'announce',
        post_id: post.id,
      })
      const opts = { origin: 'https://aurboda.example' }

      const own = await getOwnFeedPost(user, post.id, opts)
      expect(own).toMatchObject({ boost_count: 1, like_count: 1, reply_count: 0, visibility: 'followers' })
      const page = await getFeedPage(user, 10, undefined, opts)
      expect(own).toEqual(page.posts.find((p) => p.id === post.id))
    })
  })

  describe('shared exercises', () => {
    // Garmin logs the session (HR, no sets); Gravl logs the sets on an overlapping row. The post
    // references the Garmin row, so the sets only come through the merged view.
    const insertStrengthPair = async (user: string): Promise<string> => {
      const garminId = await insertActivity(user, {
        activity_type: 'strength_training',
        end_time: new Date('2026-07-01T09:00:00Z'),
        source: 'garmin',
        start_time: new Date('2026-07-01T08:00:00Z'),
        title: 'Strength',
      })
      await insertActivity(user, {
        activity_type: 'strength_training',
        data: {
          sets: [
            { exercise: 'Bench Press', reps: 8, set_type: 'warmup', weight: 60 },
            { exercise: 'Bench Press', reps: 8, weight: 80 },
            { exercise: 'Pull-up', reps: 10 },
          ],
        },
        end_time: new Date('2026-07-01T08:55:00Z'),
        source: 'gravl',
        start_time: new Date('2026-07-01T08:02:00Z'),
        title: 'Push day',
      })
      return garminId
    }

    test("a share of the Garmin row carries the Gravl row's sets in content and payload", async () => {
      const user = getTestUser()
      const garminId = await insertStrengthPair(user)
      const post = await createFeedPost(user, postInput(garminId, { include_exercises: true }))

      const dto = await serializeFeedPost(user, post, { includeStructured: true })
      expect(dto.include_exercises).toBe(true)
      expect(dto.content).toContain(
        '<p><strong>Exercises</strong><br>Bench Press: 8×60 kg (w), 8×80 kg · e1RM 101.3 kg · volume 640 kg · PR e1RM · PR weight · PR reps<br>Pull-up: 10 reps · PR reps</p>',
      )
      if (dto.structured?.kind !== 'activity') throw new Error('expected an activity payload')
      expect(dto.structured.exercises).toEqual([
        {
          metrics: [
            { key: 'e1rm', unit: 'kg', value: 101.3 },
            { key: 'maxReps', unit: 'reps', value: 8 },
            { key: 'maxWeight', unit: 'kg', value: 80 },
            { key: 'setCount', value: 1 },
            { key: 'totalReps', unit: 'reps', value: 8 },
            { key: 'volume', unit: 'kg', value: 640 },
          ],
          name: 'Bench Press',
          records: ['e1rm', 'maxWeight', 'maxReps'],
          sets: [
            { reps: 8, setType: 'warmup', weight: 60 },
            { reps: 8, weight: 80 },
          ],
        },
        {
          metrics: [
            { key: 'maxReps', unit: 'reps', value: 10 },
            { key: 'setCount', value: 1 },
            { key: 'totalReps', unit: 'reps', value: 10 },
          ],
          name: 'Pull-up',
          records: ['maxReps'],
          sets: [{ reps: 10 }],
        },
      ])
      expect(await resolveStructuredContent(user, post)).toEqual(dto.structured)
    })

    test('a share without the opt-in carries no exercises', async () => {
      const user = getTestUser()
      const garminId = await insertStrengthPair(user)
      const post = await createFeedPost(user, postInput(garminId))

      const dto = await serializeFeedPost(user, post, { includeStructured: true })
      expect(dto.include_exercises).toBe(false)
      expect(dto.content).not.toContain('Exercises')
      if (dto.structured?.kind !== 'activity') throw new Error('expected an activity payload')
      expect(dto.structured).not.toHaveProperty('exercises')
    })

    test('the flag round-trips through an update', async () => {
      const user = getTestUser()
      const garminId = await insertStrengthPair(user)
      const post = await createFeedPost(user, postInput(garminId))
      expect((await updateFeedPost(user, post.id, { include_exercises: true }))?.include_exercises).toBe(true)
      expect((await updateFeedPost(user, post.id, { include_exercises: false }))?.include_exercises).toBe(
        false,
      )
    })

    test('the preview says the session has exercises and renders them only when asked', async () => {
      const user = getTestUser()
      const garminId = await insertStrengthPair(user)
      const activity = await getActivityById(user, garminId)
      if (!activity) throw new Error('expected the activity')

      const without = await previewActivityShare(user, activity, { included_metrics: ['duration'] })
      expect(without.has_exercises).toBe(true)
      expect(without.content).not.toContain('Exercises')
      const withExercises = await previewActivityShare(user, activity, {
        include_exercises: true,
        included_metrics: ['duration'],
      })
      expect(withExercises.content).toContain('Bench Press: 8×60 kg (w), 8×80 kg')

      const post = await createFeedPost(user, postInput(garminId, { include_exercises: true }))
      expect(withExercises.content).toBe((await serializeFeedPost(user, post)).content)
    })

    test('the trend joins the exercise lines only with both opt-ins, and the preview matches', async () => {
      const user = getTestUser()
      await insertActivity(user, {
        activity_type: 'strength_training',
        data: { sets: [{ exercise: 'Bench Press', reps: 8, weight: 70 }] },
        end_time: new Date('2026-06-24T08:55:00Z'),
        source: 'gravl',
        start_time: new Date('2026-06-24T08:02:00Z'),
        title: 'Push day',
      })
      const garminId = await insertStrengthPair(user)
      const activity = await getActivityById(user, garminId)
      if (!activity) throw new Error('expected the activity')

      const both = await createFeedPost(
        user,
        postInput(garminId, { include_exercise_trends: true, include_exercises: true }),
      )
      const dto = await serializeFeedPost(user, both)
      expect(dto.include_exercise_trends).toBe(true)
      expect(dto.content).toContain(
        '<p><strong>Exercises</strong><br>Bench Press: 8×60 kg (w), 8×80 kg · e1RM 101.3 kg · volume 640 kg · PR e1RM · PR weight · trend e1RM 85.2 kg ↗ 101.3 kg, volume 537.8 kg ↗ 640 kg<br>Pull-up: 10 reps · PR reps</p>',
      )

      const preview = await previewActivityShare(user, activity, {
        include_exercise_trends: true,
        include_exercises: true,
        included_metrics: ['duration'],
      })
      expect(preview.content).toBe(dto.content)

      const exercisesOnly = await serializeFeedPost(
        user,
        await createFeedPost(user, postInput(garminId, { include_exercises: true })),
      )
      expect(exercisesOnly.include_exercise_trends).toBe(false)
      expect(exercisesOnly.content).toContain('Bench Press')
      expect(exercisesOnly.content).not.toContain('trend')

      const trendsOnly = await createFeedPost(user, postInput(garminId, { include_exercise_trends: true }))
      expect(trendsOnly.include_exercise_trends).toBe(true)
      expect((await serializeFeedPost(user, trendsOnly)).content).not.toContain('Exercises')
      const unticked = await previewActivityShare(user, activity, {
        include_exercise_trends: true,
        included_metrics: [],
      })
      expect(unticked.content).not.toContain('Exercises')
    })

    test('the trend flag round-trips through an update', async () => {
      const user = getTestUser()
      const garminId = await insertStrengthPair(user)
      const post = await createFeedPost(user, postInput(garminId))
      expect(post.include_exercise_trends).toBe(false)
      expect(
        (await updateFeedPost(user, post.id, { include_exercise_trends: true }))?.include_exercise_trends,
      ).toBe(true)
      expect(
        (await updateFeedPost(user, post.id, { include_exercises: true }))?.include_exercise_trends,
      ).toBe(true)
      expect(
        (await updateFeedPost(user, post.id, { include_exercise_trends: false }))?.include_exercise_trends,
      ).toBe(false)
    })

    test('an activity type without a categorical item field has no exercises', async () => {
      const user = getTestUser()
      const anchorId = await insertAnchor(user)
      const activity = await getActivityById(user, anchorId)
      if (!activity) throw new Error('expected the activity')
      expect(
        (await previewActivityShare(user, activity, { include_exercises: true, included_metrics: [] }))
          .has_exercises,
      ).toBe(false)
    })
  })
})
