import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  createTextPostBodySchema,
  feedPostMessageMaxLength,
  feedPostSchema,
  type LinkCard,
  linkCardSchema,
  officialFeedEntrySchema,
  publicTagPostSchema,
  timelineEntrySchema,
} from './feed.ts'

describe('createTextPostBodySchema', () => {
  test('is public by default', () => {
    assert.deepEqual(createTextPostBodySchema.parse({ message: 'Hello' }), {
      message: 'Hello',
      visibility: 'public',
    })
  })

  test('refuses blank text', () => {
    for (const message of ['', ' \n ']) {
      assert.equal(createTextPostBodySchema.safeParse({ message }).success, false)
    }
  })

  test('refuses text over the limit', () => {
    const atLimit = 'x'.repeat(feedPostMessageMaxLength)
    assert.equal(createTextPostBodySchema.safeParse({ message: atLimit }).success, true)
    assert.equal(createTextPostBodySchema.safeParse({ message: `${atLimit}x` }).success, false)
  })

  test('refuses the participants visibility', () => {
    assert.equal(
      createTextPostBodySchema.safeParse({ message: 'Hello', visibility: 'participants' }).success,
      false,
    )
  })
})

describe('the link card of a post', () => {
  const card: LinkCard = {
    description: null,
    image_height: 630,
    image_url: 'https://site.example/cake.jpg',
    image_width: 1200,
    site_name: null,
    title: 'Almond cake',
    url: 'https://site.example/cake',
  }
  const remotePost = {
    actor_uri: 'https://peer.example/users/bob',
    avatar_url: null,
    content: '<p>Cake</p>',
    display_name: 'Bob',
    handle: '@bob@peer.example',
    id: '6f1a4e0e-51f8-4e0c-9d5c-0a3f2b7f7f10',
    object_uri: 'https://peer.example/notes/1',
    published_at: '2026-12-01T10:00:00Z',
    received_at: '2026-12-01T10:00:01Z',
    tags: [],
    url: 'https://peer.example/@bob/1',
  }
  const ownPost = {
    activity_id: null,
    created_at: '2026-12-01T10:00:00Z',
    id: '6f1a4e0e-51f8-4e0c-9d5c-0a3f2b7f7f10',
    include_chart: false,
    include_exercise_trends: false,
    include_exercises: false,
    include_map: false,
    included_metrics: [],
    kind: 'text',
    series_metrics: [],
    tags: [],
    updated_at: '2026-12-01T10:00:00Z',
    visibility: 'public',
  }

  test('needs a title and a URL; the rest may be null, never missing', () => {
    assert.deepEqual(linkCardSchema.parse(card), card)
    assert.equal(linkCardSchema.safeParse({ ...card, title: null }).success, false)
    assert.equal(linkCardSchema.safeParse({ title: 'Almond cake', url: card.url }).success, false)
  })

  test('is optional on, and kept by, every post type that shows one', () => {
    for (const schema of [timelineEntrySchema, publicTagPostSchema]) {
      assert.equal(schema.parse(remotePost).card, undefined)
      assert.deepEqual(schema.parse({ ...remotePost, card }).card, card)
    }
    assert.equal(feedPostSchema.parse(ownPost).card, undefined)
    assert.deepEqual(feedPostSchema.parse({ ...ownPost, card }).card, card)
    assert.deepEqual(officialFeedEntrySchema.parse({ ...remotePost, card, origin: 'remote' }).card, card)
    assert.deepEqual(
      officialFeedEntrySchema.parse({ ...ownPost, author_username: 'alice', card, origin: 'local' }).card,
      card,
    )
  })
})
