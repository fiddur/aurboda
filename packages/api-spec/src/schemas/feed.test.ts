import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createTextPostBodySchema, feedPostMessageMaxLength } from './feed.ts'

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
