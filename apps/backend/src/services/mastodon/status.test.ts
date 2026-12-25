import { describe, expect, test } from 'vitest'

import { feedPostRecord, timelineEntryRecord } from '../../test/fake-status-store.ts'
import { heldReplyStatus, localAccount, postStatus } from './status.ts'

const ORIGIN = 'https://aurboda.example'
const POST = '0f0e0d0c-0b0a-4908-8706-050403020100'
const PARENT = '11111111-1111-4111-8111-111111111111'

const alice = localAccount(ORIGIN, 'alice', {
  avatar_url: `${ORIGIN}/u/alice/avatar.png?v=1`,
  display_name: 'Alice A',
})

describe('postStatus', () => {
  test('answers a text post as Mastodon does, its text escaped and linked', () => {
    const post = feedPostRecord({
      id: POST,
      mentions: [{ actor_uri: 'https://example.social/users/anna', handle: '@anna@example.social' }],
      message: 'Hi <b> @anna@example.social #Reading',
      tags: ['reading'],
    })
    const status = postStatus(ORIGIN, 'alice', post, alice)
    expect(status).toEqual({
      account: {
        acct: 'alice',
        avatar: `${ORIGIN}/u/alice/avatar.png?v=1`,
        avatar_static: `${ORIGIN}/u/alice/avatar.png?v=1`,
        display_name: 'Alice A',
        id: 'alice',
        url: `${ORIGIN}/u/alice`,
        username: 'alice',
      },
      content: expect.stringMatching(/^<p>Hi &lt;b&gt; .*<\/p>$/),
      created_at: '2026-12-01T10:00:00.000Z',
      edited_at: null,
      id: `alice.${POST}`,
      in_reply_to_id: null,
      spoiler_text: '',
      uri: `${ORIGIN}/users/alice/feed/${POST}`,
      url: `${ORIGIN}/u/alice/posts/${POST}`,
      visibility: 'public',
    })
    expect(status.content).toContain('href="https://example.social/users/anna"')
    expect(status.content).toContain(`href="${ORIGIN}/u/alice?tag=reading"`)
  })

  test('has an edit time once it was edited', () => {
    const post = feedPostRecord({ updated_at: new Date('2026-12-01T10:05:00Z') })
    expect(postStatus(ORIGIN, 'alice', post, alice).edited_at).toBe('2026-12-01T10:05:00.000Z')
  })

  test.each([
    ['public', 'public'],
    ['unlisted', 'unlisted'],
    ['followers', 'private'],
    ['participants', 'private'],
  ] as const)('answers %s as %s', (visibility, answered) => {
    expect(postStatus(ORIGIN, 'alice', feedPostRecord({ visibility }), alice).visibility).toBe(answered)
  })

  test('names the answered status when it is a post of this server', () => {
    const reply = (in_reply_to_uri: string) =>
      postStatus(ORIGIN, 'alice', feedPostRecord({ in_reply_to_uri, kind: 'reply' }), alice).in_reply_to_id
    expect(reply(`${ORIGIN}/users/bob/feed/${PARENT}`)).toBe(`bob.${PARENT}`)
    expect(reply('https://mastodon.example/notes/1')).toBeNull()
  })

  test('shows an app’s reply as plain text and one written in Aurboda as its markdown', () => {
    const reply = {
      in_reply_to_actor_uri: 'https://mastodon.example/users/bo',
      in_reply_to_handle: '@bo@mastodon.example',
      kind: 'reply',
      message: '**Yes**',
    } as const
    const contentOf = (app_client_id: string | null) =>
      postStatus(ORIGIN, 'alice', feedPostRecord({ ...reply, app_client_id }), alice).content
    expect(contentOf('aur_app')).toBe('<p>**Yes**</p>')
    expect(contentOf(null)).toContain('<strong>Yes</strong>')
  })
})

describe('heldReplyStatus', () => {
  test('answers a reply from another server under its own addresses', () => {
    const entry = timelineEntryRecord({ edited_at: new Date('2026-12-01T12:00:00Z'), id: POST })
    expect(heldReplyStatus(ORIGIN, 'alice', entry, `alice.${PARENT}`)).toEqual({
      account: {
        acct: 'bo@mastodon.example',
        avatar: 'https://mastodon.example/bo.png',
        avatar_static: 'https://mastodon.example/bo.png',
        display_name: 'Bo',
        id: 'https://mastodon.example/users/bo',
        url: 'https://mastodon.example/users/bo',
        username: 'bo',
      },
      content: '<p>A reply</p>',
      created_at: '2026-12-01T11:00:00.000Z',
      edited_at: '2026-12-01T12:00:00.000Z',
      id: `r.alice.${POST}`,
      in_reply_to_id: `alice.${PARENT}`,
      spoiler_text: '',
      uri: `https://mastodon.example/notes/${POST}`,
      url: `https://mastodon.example/@bo/${POST}`,
      visibility: 'public',
    })
  })

  test('does without what was never told: a handle, a name, a picture and a page', () => {
    const entry = timelineEntryRecord({ avatar_url: null, display_name: null, handle: null, url: null })
    const status = heldReplyStatus(ORIGIN, 'alice', entry, null)
    expect(status.account).toMatchObject({
      acct: 'bo@mastodon.example',
      avatar: '',
      display_name: '',
      username: 'bo',
    })
    expect(status.url).toBe(entry.object_uri)
  })

  test('is another user’s own status when it was written on this server', () => {
    const entry = timelineEntryRecord({
      actor_uri: `${ORIGIN}/users/bob`,
      avatar_url: `${ORIGIN}/u/bob/avatar.png`,
      display_name: 'Bob',
      handle: '@bob@aurboda.example',
      object_uri: `${ORIGIN}/users/bob/feed/${POST}`,
    })
    expect(heldReplyStatus(ORIGIN, 'alice', entry, null)).toMatchObject({
      account: { acct: 'bob', display_name: 'Bob', id: 'bob', url: `${ORIGIN}/u/bob` },
      id: `bob.${POST}`,
      url: `${ORIGIN}/u/bob/posts/${POST}`,
    })
  })
})
