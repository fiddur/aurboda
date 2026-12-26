import { describe, expect, test } from 'vitest'

import { ownPostCardSource } from './own-post.ts'
import { previewUrlOf } from './pick-link.ts'

const HOST = 'https://aurboda.example'

const post = (over: Partial<Parameters<typeof ownPostCardSource>[1]> = {}) => ({
  id: 'p1',
  in_reply_to_actor_uri: null,
  in_reply_to_handle: null,
  kind: 'text' as const,
  mentions: [],
  message: 'Baked this: https://site.example/cake#top',
  ...over,
})

const pick = (over: Parameters<typeof post>[0], webHost: string | undefined = HOST) => {
  const source = ownPostCardSource('alice', post(over), webHost)
  return source && previewUrlOf(source)
}

describe('ownPostCardSource', () => {
  test('a text post previews the first address in its text', () => {
    expect(pick({})).toBe('https://site.example/cake')
    expect(pick({}, undefined)).toBe('https://site.example/cake')
    expect(pick({ message: null })).toBeNull()
  })

  test('a reply previews its own link, not the account it answers', () => {
    const reply = {
      in_reply_to_actor_uri: 'https://peer.example/users/bob',
      in_reply_to_handle: '@bob@peer.example',
      kind: 'reply' as const,
    }
    expect(pick({ ...reply, message: 'See [this](https://site.example/cake)' })).toBe(
      'https://site.example/cake',
    )
    expect(pick({ ...reply, message: 'Yes' })).toBeNull()
    expect(pick({ ...reply, app_client_id: 'app', message: 'See https://site.example/cake' })).toBe(
      'https://site.example/cake',
    )
  })

  test('skips the post’s own page and its author', () => {
    expect(pick({ message: `${HOST}/u/alice/posts/p1 ${HOST}/users/alice` })).toBeNull()
  })

  test.each(['activity', 'article', 'challenge', 'dashboard', 'exercise'] as const)(
    'the kind %s has none',
    (kind) => {
      expect(ownPostCardSource('alice', post({ kind }), HOST)).toBeNull()
    },
  )
})
