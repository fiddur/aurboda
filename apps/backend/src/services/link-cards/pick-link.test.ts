import { describe, expect, test } from 'vitest'

import { type LinkCardSource, MAX_LINK_URL_LENGTH, previewUrlOf } from './pick-link.ts'

const pick = (content: string, rest: Omit<LinkCardSource, 'content'> = {}) =>
  previewUrlOf({ content, ...rest })

const PAGE = '<a href="https://site.example/page">page</a>'

describe('previewUrlOf', () => {
  test('takes the first link, normalised and without its fragment', () => {
    expect(pick(`<p><a href="https://SITE.example:443/r/å?a=1&amp;b=2#top">x</a> ${PAGE}</p>`)).toBe(
      'https://site.example/r/%C3%A5?a=1&b=2',
    )
  })

  test('is null without a link, and for an anchor without an address', () => {
    expect(pick('<p>https://site.example/typed</p>')).toBeNull()
    expect(pick('<a>x</a><a href="">y</a>')).toBeNull()
  })

  test.each([
    ['a mention', '<a class="u-url mention" href="https://peer.example/@bob">@bob</a>'],
    ['a hashtag', '<a class="mention hashtag" href="https://peer.example/tags/run">#run</a>'],
    ['a rel=tag link', '<a rel="nofollow tag" href="https://peer.example/t/run">#run</a>'],
    ['an h-card', '<a class="h-card" href="https://peer.example/@bob">bob</a>'],
    ['a quoted post', '<span class="quote-inline"><br>RE: <a href="https://peer.example/1">x</a></span>'],
    ['an http link', '<a href="http://site.example/plain">x</a>'],
    ['another scheme', '<a href="mailto:someone@site.example">x</a>'],
    ['a relative link', '<a href="/page">x</a>'],
    ['a link with credentials', '<a href="https://user:pass@site.example/">x</a>'],
    ['an over-long link', `<a href="https://site.example/${'x'.repeat(MAX_LINK_URL_LENGTH)}">x</a>`],
  ])('skips %s and takes the next link', (_name, link) => {
    expect(pick(link)).toBeNull()
    expect(pick(`<p>${link}</p><p>${PAGE}</p>`)).toBe('https://site.example/page')
  })

  test('takes a link after a quoted post in the same paragraph', () => {
    expect(
      pick(`<p><span class="quote-inline"><a href="https://peer.example/1">x</a></span> ${PAGE}</p>`),
    ).toBe('https://site.example/page')
  })

  test('skips links to the post itself and to its author', () => {
    const own = {
      actor_uri: 'https://peer.example/users/bob',
      object_uri: 'https://peer.example/notes/1',
      url: 'https://peer.example/@bob/1',
    }
    for (const href of Object.values(own)) {
      expect(pick(`<a href="${href}">x</a>`, own)).toBeNull()
      expect(pick(`<a href="${href}">x</a>${PAGE}`, own)).toBe('https://site.example/page')
    }
  })

  test('picks nothing on a post with pictures or a native render', () => {
    expect(pick(PAGE, { images: [{ url: 'https://peer.example/a.png' }] })).toBeNull()
    expect(pick(PAGE, { structured: { kind: 'activity' } })).toBeNull()
    expect(pick(PAGE, { images: [], structured: null })).toBe('https://site.example/page')
  })

  test('picks nothing on a post that is, or may be, a direct message', () => {
    expect(pick(PAGE, { mentions_me: true, visibility: 'private' })).toBeNull()
    expect(pick(PAGE, { mentions_me: true, visibility: null })).toBeNull()
    expect(pick(PAGE, { mentions_me: true })).toBeNull()
  })

  test('picks the link of a followers-only post, and of a public one that mentions the reader', () => {
    expect(pick(PAGE, { mentions_me: false, visibility: 'private' })).toBe('https://site.example/page')
    expect(pick(PAGE, { mentions_me: true, visibility: 'public' })).toBe('https://site.example/page')
    expect(pick(PAGE, { mentions_me: true, visibility: 'unlisted' })).toBe('https://site.example/page')
  })
})
