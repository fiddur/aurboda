import type { FollowingActor } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { addressHost, followState, originalHref, uriFromQuery } from './interaction'

const POST = 'https://fosstodon.org/users/dpecos/statuses/109574160582937075'

describe('uriFromQuery', () => {
  test('reads the address, and is null without one', () => {
    expect(uriFromQuery({ uri: ` ${POST} ` })).toBe(POST)
    expect(uriFromQuery({ uri: '  ' })).toBeNull()
    expect(uriFromQuery({})).toBeNull()
  })
})

describe('addressHost', () => {
  test.each([
    [POST, 'fosstodon.org'],
    ['@dpecos@fosstodon.org', 'fosstodon.org'],
    ['dpecos@fosstodon.org', 'fosstodon.org'],
    ['acct:dpecos@fosstodon.org', 'fosstodon.org'],
    ['nonsense', null],
  ])('%s → %s', (uri, host) => {
    expect(addressHost(uri)).toBe(host)
  })
})

describe('originalHref', () => {
  test('links an https URL', () => {
    expect(originalHref(POST)).toBe(POST)
  })

  test.each([
    'http://fosstodon.org/x',
    'javascript:alert(1)',
    'data:text/html,x',
    '@a@b.example',
    'nonsense',
  ])('never links %s', (uri) => {
    expect(originalHref(uri)).toBeNull()
  })
})

describe('followState', () => {
  const follow = (accepted: boolean): FollowingActor => ({
    accepted,
    actor_uri: 'https://fosstodon.org/users/dpecos',
    avatar_url: null,
    created_at: '2026-12-25T10:00:00.000Z',
    display_name: null,
    handle: null,
    id: '00000000-0000-4000-8000-000000000001',
    notify_on_post: false,
  })

  test('reads the follow the lookup answered with', () => {
    expect(followState({ following: null, is_self: false })).toBe('none')
    expect(followState({ following: follow(false), is_self: false })).toBe('requested')
    expect(followState({ following: follow(true), is_self: false })).toBe('following')
  })

  test('a follow just made wins over the lookup', () => {
    expect(followState({ following: null, is_self: false }, follow(false))).toBe('requested')
    expect(followState({ following: null, is_self: false }, follow(true))).toBe('following')
  })

  test('your own account is never followable', () => {
    expect(followState({ following: null, is_self: true })).toBe('self')
  })
})
