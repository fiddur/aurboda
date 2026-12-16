import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  MEDIA_ARTIST_MAX_LENGTH,
  mediaPlaysQuerySchema,
  mediaSummaryQuerySchema,
  setMediaArtistKindBodySchema,
} from './media.ts'

const window = { end: '2026-01-11T00:00:00Z', start: '2026-01-10T00:00:00Z' }

describe('mediaPlaysQuerySchema', () => {
  it('orders ascending with no artist or limit by default', () => {
    assert.deepEqual(mediaPlaysQuerySchema.parse(window), { ...window, order: 'asc' })
  })

  it('takes an artist, a descending order and a limit given as text', () => {
    assert.deepEqual(
      mediaPlaysQuerySchema.parse({ ...window, artist: 'The Paper Lanterns', limit: '10', order: 'desc' }),
      { ...window, artist: 'The Paper Lanterns', limit: 10, order: 'desc' },
    )
  })

  for (const limit of [0, 501, 2.5]) {
    it(`rejects limit ${limit}`, () => {
      assert.equal(mediaPlaysQuerySchema.safeParse({ ...window, limit }).success, false)
    })
  }

  it('accepts limits 1 and 500', () => {
    assert.equal(mediaPlaysQuerySchema.safeParse({ ...window, limit: 1 }).success, true)
    assert.equal(mediaPlaysQuerySchema.safeParse({ ...window, limit: 500 }).success, true)
  })

  it('rejects an unknown order and an over-long artist', () => {
    assert.equal(mediaPlaysQuerySchema.safeParse({ ...window, order: 'newest' }).success, false)
    assert.equal(
      mediaPlaysQuerySchema.safeParse({ ...window, artist: 'a'.repeat(MEDIA_ARTIST_MAX_LENGTH + 1) }).success,
      false,
    )
  })
})

describe('mediaSummaryQuerySchema', () => {
  it('lists 10 of each by default', () => {
    assert.equal(mediaSummaryQuerySchema.parse(window).limit, 10)
  })

  it('accepts limits 1 and 1000', () => {
    assert.equal(mediaSummaryQuerySchema.safeParse({ ...window, limit: 1 }).success, true)
    assert.equal(mediaSummaryQuerySchema.safeParse({ ...window, limit: '1000' }).success, true)
  })

  for (const limit of [0, 1001]) {
    it(`rejects limit ${limit}`, () => {
      assert.equal(mediaSummaryQuerySchema.safeParse({ ...window, limit }).success, false)
    })
  }
})

describe('setMediaArtistKindBodySchema', () => {
  it('accepts an artist and a kind', () => {
    assert.equal(setMediaArtistKindBodySchema.safeParse({ artist: 'Why?', kind: 'spoken' }).success, true)
  })

  for (const artist of ['   ', '́', ' ́̈ ']) {
    it(`rejects ${JSON.stringify(artist)}, blank once folded`, () => {
      const result = setMediaArtistKindBodySchema.safeParse({ artist, kind: 'music' })
      assert.equal(result.success, false)
      assert.equal(result.error?.issues[0]?.message, 'artist must not be blank')
    })
  }
})
