import { randomUUID } from 'node:crypto'

import type { FeedPostRecord, TimelineEntryRecord } from '../db/index.ts'
import type { StatusStore } from '../services/mastodon/statuses.ts'

export const feedPostRecord = (over: Partial<FeedPostRecord> = {}): FeedPostRecord => {
  const created_at = over.created_at ?? new Date('2026-12-01T10:00:00Z')
  return {
    activity_id: null,
    app_client_id: null,
    article: null,
    autoshare_rule_id: null,
    challenge: null,
    challenge_uri: null,
    created_at,
    dashboard: null,
    exercise: null,
    id: randomUUID(),
    image_token: 'tok',
    in_reply_to_actor_uri: null,
    in_reply_to_handle: null,
    in_reply_to_uri: null,
    include_chart: false,
    include_exercise_trends: false,
    include_exercises: false,
    include_map: false,
    included_metrics: [],
    kind: 'text',
    mentions: [],
    message: 'A post',
    series_metrics: [],
    tags: [],
    updated_at: created_at,
    visibility: 'public',
    ...over,
  }
}

export const timelineEntryRecord = (over: Partial<TimelineEntryRecord> = {}): TimelineEntryRecord => {
  const id = over.id ?? randomUUID()
  return {
    actor_uri: 'https://mastodon.example/users/bo',
    avatar_url: 'https://mastodon.example/bo.png',
    boost_of_uri: null,
    boosted_by_actor_uri: null,
    boosted_by_display_name: null,
    boosted_by_handle: null,
    content: '<p>A reply</p>',
    display_name: 'Bo',
    edited_at: null,
    handle: '@bo@mastodon.example',
    id,
    images: null,
    in_reply_to_uri: null,
    looked_up: false,
    mentions_me: false,
    object_uri: `https://mastodon.example/notes/${id}`,
    published_at: new Date('2026-12-01T11:00:00Z'),
    received_at: new Date('2026-12-01T11:00:01Z'),
    structured: null,
    tags: [],
    url: `https://mastodon.example/@bo/${id}`,
    visibility: 'public',
    ...over,
  }
}

const missingDatabase = () => Object.assign(new Error('database does not exist'), { code: '3D000' })

const isOpen = ({ visibility }: { visibility?: string | null }) =>
  visibility === 'public' || visibility === 'unlisted'

/** The feed posts and timelines of the users in `posts` in memory; anyone else has no database. */
export const createFakeStatusStore = (users: readonly string[]) => {
  const posts = new Map<string, FeedPostRecord[]>(users.map((user) => [user, []]))
  const held = new Map<string, TimelineEntryRecord[]>(users.map((user) => [user, []]))
  const keys = new Map<string, FeedPostRecord>()
  const reads: string[] = []
  const of = <T>(rows: Map<string, T[]>, user: string): T[] => {
    reads.push(user)
    const own = rows.get(user)
    if (!own) throw missingDatabase()
    return own
  }
  const keyOf = (user: string, client: string, key: string) => JSON.stringify([user, client, key])

  const store: StatusStore = {
    createPost: async (user, { app_client_id, idempotency_key, ...input }) => {
      const key = idempotency_key === undefined ? null : keyOf(user, app_client_id, idempotency_key)
      const first = key == null ? undefined : keys.get(key)
      if (first) return { created: false, record: first }
      const now = new Date()
      const record = feedPostRecord({ ...input, app_client_id, created_at: now, updated_at: now })
      of(posts, user).push(record)
      if (key != null) keys.set(key, record)
      return { created: true, record }
    },
    getPost: async (user, id) => of(posts, user).find((post) => post.id === id) ?? null,
    getPostByKey: async (user, client, key) => keys.get(keyOf(user, client, key)) ?? null,
    listHeldReplies: async (user, uris, limit) =>
      of(held, user)
        .filter((entry) => entry.in_reply_to_uri != null && uris.includes(entry.in_reply_to_uri))
        .filter((entry) => entry.boost_of_uri == null && isOpen(entry))
        .slice(0, limit),
    listOwnReplies: async (user, uris, limit) =>
      of(posts, user)
        .filter((post) => post.in_reply_to_uri != null && uris.includes(post.in_reply_to_uri))
        .filter((post) => post.kind === 'reply' && isOpen(post))
        .slice(0, limit),
    presentation: async (user) => ({
      avatar_url: `https://aurboda.example/u/${user}/avatar.png`,
      display_name: null,
    }),
  }

  const addPost = (user: string, over: Partial<FeedPostRecord> = {}): FeedPostRecord => {
    const post = feedPostRecord(over)
    of(posts, user).push(post)
    return post
  }
  const addHeld = (user: string, over: Partial<TimelineEntryRecord> = {}): TimelineEntryRecord => {
    const entry = timelineEntryRecord(over)
    of(held, user).push(entry)
    return entry
  }
  return { addHeld, addPost, held, posts, reads, store }
}
