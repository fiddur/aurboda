import { Announce, Note, Person } from '@fedify/fedify/vocab'
import { describe, expect, test } from 'vitest'

import type { FeedFollowingRecord, TimelineAuthor, TimelineEntryRecord } from '../db/index.ts'

import { parseFediverseAddress, type ResolveDeps, resolveFediverseUrl } from './feed-resolve.ts'
import { serializeTimelineEntry } from './timeline.ts'

const ORIGIN = 'https://aurboda.example'
const ALICE = 'https://remote.example/users/alice'
const NOTE = 'https://remote.example/users/alice/statuses/1'
const PAGE = 'https://remote.example/@alice/1'

const alice = (url: URL | null = new URL('https://remote.example/@alice')) =>
  new Person({
    id: new URL(ALICE),
    inbox: new URL(`${ALICE}/inbox`),
    name: 'Alice',
    preferredUsername: 'alice',
    url,
  })

const note = (over: { id?: URL; attribution?: URL | null } = {}) =>
  new Note({
    attribution: over.attribution === undefined ? new URL(ALICE) : over.attribution,
    content: '<p>Hello</p>',
    id: over.id ?? new URL(NOTE),
  })

const author: TimelineAuthor = {
  actor_uri: ALICE,
  avatar_url: null,
  display_name: 'Alice',
  handle: '@alice@remote.example',
}

const row = (over: Partial<TimelineEntryRecord> = {}): TimelineEntryRecord => ({
  ...author,
  boost_of_uri: null,
  boosted_by_actor_uri: null,
  boosted_by_display_name: null,
  boosted_by_handle: null,
  content: '<p>Hello</p>',
  id: '00000000-0000-4000-8000-000000000001',
  images: null,
  in_reply_to_uri: null,
  looked_up: true,
  mentions_me: false,
  object_uri: NOTE,
  published_at: new Date('2026-12-01T08:00:00Z'),
  received_at: new Date('2026-12-01T08:00:05Z'),
  structured: null,
  tags: [],
  url: PAGE,
  ...over,
})

const follow = (accepted: boolean): FeedFollowingRecord => ({
  accepted,
  actor_uri: ALICE,
  avatar_url: null,
  created_at: new Date('2026-12-01T10:00:00Z'),
  display_name: 'Alice',
  handle: '@alice@remote.example',
  id: '00000000-0000-4000-8000-000000000002',
  inbox_uri: `${ALICE}/inbox`,
  notify_on_post: false,
  shared_inbox_uri: null,
  tag: null,
})

const setup = (over: Partial<ResolveDeps> = {}) => {
  const ingested: string[] = []
  const lookups: string[] = []
  const { lookup = async () => null, ...rest } = over
  const deps: ResolveDeps = {
    findShownEntry: async () => null,
    getFollowing: async () => null,
    ingest: async (_user, stored) => {
      ingested.push(stored.id!.href)
      return true
    },
    loadEntry: async () => row(),
    lookup: (target) => {
      lookups.push(target)
      return lookup(target)
    },
    origin: ORIGIN,
    resolveAuthor: async () => author,
    serializeEntry: async (_user, record) => serializeTimelineEntry(record),
    ...rest,
  }
  return { ingested, lookups, resolve: (uri: string) => resolveFediverseUrl(deps, 'me', uri) }
}

describe('parseFediverseAddress', () => {
  test.each([
    [PAGE, PAGE, 'remote.example'],
    [`  ${PAGE}  `, PAGE, 'remote.example'],
    ['https://remote.example:8443/x', 'https://remote.example:8443/x', 'remote.example:8443'],
    ['@alice@remote.example', '@alice@remote.example', null],
    ['alice@remote.example', '@alice@remote.example', null],
    ['acct:alice@remote.example', '@alice@remote.example', null],
  ])('accepts %s', (raw, target, host) => {
    expect(parseFediverseAddress(raw, ORIGIN)).toEqual({ host, ok: true, target })
  })

  test.each([
    'http://remote.example/@alice/1',
    'javascript:alert(1)',
    'javascript:alert@remote.example',
    'file:///etc/passwd',
    'alice',
    '@alice',
    '@alice@',
    '@alice@remote.example/path',
    'not a url',
    '',
  ])('refuses %j', (raw) => {
    expect(parseFediverseAddress(raw, ORIGIN)).toMatchObject({ ok: false, status: 400 })
  })

  test('refuses an address on this server', () => {
    expect(parseFediverseAddress(`${ORIGIN}/users/me/feed/1`, `${ORIGIN}/`)).toMatchObject({
      ok: false,
      status: 422,
    })
  })
})

describe('resolveFediverseUrl: accounts', () => {
  test('describes the account, storing nothing', async () => {
    const { ingested, resolve } = setup({ lookup: async () => alice() })
    expect(await resolve('@alice@remote.example')).toEqual({
      account: {
        actor_uri: ALICE,
        avatar_url: null,
        display_name: 'Alice',
        following: null,
        handle: '@alice@remote.example',
        is_self: false,
        url: 'https://remote.example/@alice',
      },
      kind: 'account',
      ok: true,
    })
    expect(ingested).toEqual([])
  })

  test.each([false, true])('carries the reader’s follow (accepted: %s)', async (accepted) => {
    const { resolve } = setup({ getFollowing: async () => follow(accepted), lookup: async () => alice() })
    const result = await resolve(ALICE)
    expect(result).toMatchObject({ account: { following: { accepted, actor_uri: ALICE } } })
    expect(JSON.stringify(result)).not.toContain('inbox')
  })

  test('marks the reader’s own account', async () => {
    const me = new Person({ id: new URL(`${ORIGIN}/users/me`), preferredUsername: 'me' })
    const { resolve } = setup({ lookup: async () => me })
    expect(await resolve('@me@aurboda.example')).toMatchObject({ account: { is_self: true } })
  })

  test('drops a profile link that is not http(s)', async () => {
    const { resolve } = setup({ lookup: async () => alice(new URL('javascript:alert(1)')) })
    expect(await resolve(ALICE)).toMatchObject({ account: { url: null } })
  })
})

describe('resolveFediverseUrl: posts', () => {
  test('stores the post and answers its entry', async () => {
    const { ingested, lookups, resolve } = setup({ lookup: async () => note() })
    expect(await resolve(PAGE)).toMatchObject({ entry: { id: row().id, object_uri: NOTE }, kind: 'post' })
    expect(lookups).toEqual([PAGE])
    expect(ingested).toEqual([NOTE])
  })

  test.each([
    ['direct entry', row({ looked_up: false })],
    [
      'boost card',
      row({ boost_of_uri: NOTE, looked_up: false, object_uri: 'https://other.example/announces/1' }),
    ],
  ])('answers the %s already showing it, storing nothing', async (_name, shown) => {
    const { ingested, resolve } = setup({ findShownEntry: async () => shown, lookup: async () => note() })
    expect(await resolve(PAGE)).toMatchObject({ entry: { object_uri: shown.object_uri }, kind: 'post' })
    expect(ingested).toEqual([])
  })

  test('fetches a post only opened before afresh, for its author’s edits', async () => {
    const { ingested, resolve } = setup({ findShownEntry: async () => row(), lookup: async () => note() })
    expect(await resolve(PAGE)).toMatchObject({ entry: { object_uri: NOTE }, kind: 'post' })
    expect(ingested).toEqual([NOTE])
  })

  test('answers the copy of a post opened before when its author cannot be read', async () => {
    const { ingested, resolve } = setup({
      findShownEntry: async () => row(),
      lookup: async () => note(),
      resolveAuthor: async () => null,
    })
    expect(await resolve(PAGE)).toMatchObject({ entry: { object_uri: NOTE }, kind: 'post' })
    expect(ingested).toEqual([])
  })

  test.each([
    ['lives on another host than the one asked', note({ id: new URL('https://evil.example/1') })],
    ['names no author', note({ attribution: null })],
    ['names an author on another host', note({ attribution: new URL('https://evil.example/users/eve') })],
  ])('422 when the post %s', async (_name, object) => {
    const { ingested, resolve } = setup({ lookup: async () => object })
    expect(await resolve(PAGE)).toMatchObject({ ok: false, status: 422 })
    expect(ingested).toEqual([])
  })

  test('fetches no author for a post it refuses', async () => {
    const authors: string[] = []
    const { resolve } = setup({
      lookup: async () => note({ attribution: new URL('https://evil.example/users/eve') }),
      resolveAuthor: async (_user, id) => {
        authors.push(id.href)
        return author
      },
    })
    await resolve(PAGE)
    expect(authors).toEqual([])
  })

  test('422 when a handle leads to a post', async () => {
    const { ingested, resolve } = setup({ lookup: async () => note() })
    expect(await resolve('@alice@remote.example')).toMatchObject({ ok: false, status: 422 })
    expect(ingested).toEqual([])
  })

  test('422 when the post is refused on storing', async () => {
    const { resolve } = setup({ ingest: async () => false, lookup: async () => note() })
    expect(await resolve(PAGE)).toMatchObject({ ok: false, status: 422 })
  })

  test('502 when the author cannot be read', async () => {
    const { ingested, resolve } = setup({ lookup: async () => note(), resolveAuthor: async () => null })
    expect(await resolve(PAGE)).toMatchObject({ ok: false, status: 502 })
    expect(ingested).toEqual([])
  })
})

describe('resolveFediverseUrl: failures', () => {
  test.each<[string, ResolveDeps['lookup']]>([
    ['finds nothing', async () => null],
    ['throws', () => Promise.reject(new Error('ECONNREFUSED'))],
    ['never answers', () => new Promise(() => {})],
  ])('404 when the lookup %s', async (_name, lookup) => {
    const { resolve } = setup({ lookup, lookupTimeoutMs: 20 })
    expect(await resolve(PAGE)).toMatchObject({ ok: false, status: 404 })
  })

  test('422 for anything but a post or an account', async () => {
    const { resolve } = setup({ lookup: async () => new Announce({ id: new URL(`${NOTE}/activity`) }) })
    expect(await resolve(PAGE)).toMatchObject({ ok: false, status: 422 })
  })

  test('looks nothing up for an address it refuses', async () => {
    const { lookups, resolve } = setup()
    expect(await resolve('http://remote.example/1')).toMatchObject({ status: 400 })
    expect(await resolve(`${ORIGIN}/u/me`)).toMatchObject({ status: 422 })
    expect(lookups).toEqual([])
  })
})
