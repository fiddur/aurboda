import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { feedPostMessageMaxLength } from './feed.ts'
import { mastodonStatusBodySchema } from './mastodon.ts'

const messageOf = (body: unknown) => mastodonStatusBodySchema.safeParse(body).error?.issues[0]?.message

describe('mastodonStatusBodySchema', () => {
  test('trims the text and drops what Aurboda has no use for', () => {
    assert.deepEqual(
      mastodonStatusBodySchema.parse({
        language: 'en',
        media_ids: [],
        status: ' Hi\n',
        visibility: 'private',
      }),
      { status: 'Hi', visibility: 'private' },
    )
    assert.deepEqual(mastodonStatusBodySchema.parse({ in_reply_to_id: null, status: 'Hi' }), {
      in_reply_to_id: null,
      status: 'Hi',
    })
  })

  test('measures the trimmed text', () => {
    const atLimit = 'x'.repeat(feedPostMessageMaxLength)
    assert.equal(mastodonStatusBodySchema.safeParse({ status: `  ${atLimit}  ` }).success, true)
    assert.match(messageOf({ status: `${atLimit}x` }) ?? '', /1 to 2000 characters/)
  })

  const refused: [unknown, RegExp][] = [
    [{}, /^status must be a text/],
    [{ status: '  \n ' }, /^status must be a text/],
    [{ status: 'Hi', visibility: 'direct' }, /^visibility must be public, unlisted or private$/],
    [{ in_reply_to_id: 7, status: 'Hi' }, /^in_reply_to_id must be/],
  ]
  for (const [body, message] of refused) {
    test(`refuses ${JSON.stringify(body)} with a sentence`, () => {
      assert.match(messageOf(body) ?? '', message)
    })
  }
})
