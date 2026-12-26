import { describe, expect, test, vi } from 'vitest'

import type { FeedPostRecord } from '../db/index.ts'
import type { ArticleMentionDeps } from './article-mentions.ts'

import { createTextPostFor, TEXT_POST_NEEDS_TEXT, textPostEdit } from './text-posts.ts'

const ANNA = { actor_uri: 'https://example.social/users/anna', handle: '@anna@example.social' }

const deps = (): ArticleMentionDeps => ({
  resolveRemote: vi.fn(async (_user: string, handle: string) =>
    handle === ANNA.handle ? ANNA.actor_uri : null,
  ),
  userExists: async () => false,
  webHost: 'https://aurboda.example',
})

describe('createTextPostFor', () => {
  test('stores the trimmed text with its typed tags alone and the mentions that resolve', async () => {
    const record = { id: 'p1' } as FeedPostRecord
    const create = vi.fn(async () => record)
    const message = ' Hi @anna@example.social and @ghost@example.org #Reading\n'
    expect(await createTextPostFor(deps(), 'alice', { message, visibility: 'unlisted' }, create)).toBe(record)
    expect(create).toHaveBeenCalledWith('alice', {
      mentions: [ANNA],
      message: message.trim(),
      tags: ['reading'],
      visibility: 'unlisted',
    })
  })
})

describe('textPostEdit', () => {
  test('an edit that leaves the text alone leaves the mentions alone', async () => {
    expect(await textPostEdit(deps(), 'alice', { mentions: [ANNA] }, undefined)).toEqual({ ok: true })
  })

  test('clearing the text is refused', async () => {
    expect(await textPostEdit(deps(), 'alice', { mentions: [] }, null)).toEqual({
      error: TEXT_POST_NEEDS_TEXT,
      ok: false,
    })
  })

  test('new text resolves its own mentions, keeping a stored account without a lookup', async () => {
    const d = deps()
    expect(await textPostEdit(d, 'alice', { mentions: [ANNA] }, 'Bye @anna@example.social')).toEqual({
      mentions: [ANNA],
      ok: true,
    })
    expect(d.resolveRemote).not.toHaveBeenCalled()
    expect(await textPostEdit(d, 'alice', { mentions: [ANNA] }, 'Bye')).toEqual({ mentions: [], ok: true })
  })
})
