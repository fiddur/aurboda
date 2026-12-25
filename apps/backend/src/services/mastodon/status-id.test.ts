import { describe, expect, test } from 'vitest'

import { heldReplyId, localPostOfUri, parseStatusId, statusId } from './status-id.ts'

const POST = '0f0e0d0c-0b0a-4908-8706-050403020100'

describe('parseStatusId', () => {
  test('reads back the id of a post', () => {
    expect(parseStatusId(statusId('alice_1', POST))).toEqual({ post_id: POST, user: 'alice_1' })
  })

  test.each([
    heldReplyId('alice', POST),
    '',
    'alice',
    POST,
    `.${POST}`,
    'alice.',
    'alice.123',
    `al.${POST}`,
    `Alice.${POST}`,
    `postgres.${POST}`,
    `alice.${POST}.x`,
    `alice/x.${POST}`,
  ])('is null for %j', (id) => {
    expect(parseStatusId(id)).toBeNull()
  })
})

describe('localPostOfUri', () => {
  test.each(['https://aurboda.example', 'https://aurboda.example/', 'https://host.example/aurboda'])(
    'reads an object URI of %s',
    (origin) => {
      const uri = `${origin.replace(/\/$/, '')}/users/alice/feed/${POST}`
      expect(localPostOfUri(origin, uri)).toEqual({ post_id: POST, user: 'alice' })
    },
  )

  test.each([
    `https://other.example/users/alice/feed/${POST}`,
    `https://aurboda.example.evil.example/users/alice/feed/${POST}`,
    'https://aurboda.example/users/alice/feed/9',
    `https://aurboda.example/users/alice/feed/${POST}/replies`,
    `https://aurboda.example/users/alice/challenges/${POST}`,
    'https://aurboda.example/users/alice',
  ])('is null for %s', (uri) => {
    expect(localPostOfUri('https://aurboda.example', uri)).toBeNull()
  })
})
