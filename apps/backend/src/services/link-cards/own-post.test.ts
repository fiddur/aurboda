import { describe, expect, test, vi } from 'vitest'

import type { LinkCardSource } from './pick-link.ts'

import { ownPostCards, ownPostCardSource } from './own-post.ts'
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

describe('ownPostCards', () => {
  const CARD = {
    description: null,
    image_height: null,
    image_url: null,
    image_width: null,
    site_name: null,
    title: 'Cake',
    url: 'https://site.example/cake',
  }

  test('looks a page of posts up at once and answers by post id', async () => {
    const asked: LinkCardSource[][] = []
    const attach = async <T extends LinkCardSource>(items: T[]) => {
      asked.push(items)
      return items.map((item) => (item.content.includes('/cake') ? { ...item, card: CARD } : item))
    }
    const cards = await ownPostCards(
      [
        { post: post({ id: 'p1' }), user: 'alice' },
        { post: post({ id: 'p2', message: 'https://site.example/pie' }), user: 'bob' },
        { post: post({ id: 'p3', kind: 'activity' }), user: 'alice' },
      ],
      { linkCards: { attach }, webHost: HOST },
    )
    expect([...cards]).toEqual([['p1', CARD]])
    expect(asked.map((items) => items.map((item) => item.object_uri))).toEqual([
      [`${HOST}/users/alice/feed/p1`, `${HOST}/users/bob/feed/p2`],
    ])
  })

  test('asks for nothing when no post can have a card', async () => {
    const attach = vi.fn(async () => [])
    const cards = await ownPostCards([{ post: post({ kind: 'article' }), user: 'alice' }], {
      linkCards: { attach },
    })
    expect(cards.size).toBe(0)
    expect(attach).not.toHaveBeenCalled()
  })
})
