import { describe, expect, test } from 'vitest'

import { hashtagLinks, linkifyHashtags } from './hashtag-html.ts'
import { renderTextPostHtml } from './text-object.ts'

const link = (href: string) =>
  `<a href="${href}" rel="nofollow noopener noreferrer" target="_blank">${href}</a>`
const ANNA = { actor_uri: 'https://example.social/users/anna', handle: '@anna@example.social' }
const annaLink = (written: string) =>
  `<span class="h-card"><a href="${ANNA.actor_uri}" class="u-url mention">${written}</a></span>`

describe('renderTextPostHtml', () => {
  test('escapes what is typed', () => {
    expect(renderTextPostHtml('<script>alert("1")</script> & co')).toBe(
      '<p>&lt;script&gt;alert(&quot;1&quot;)&lt;/script&gt; &amp; co</p>',
    )
  })

  test('blank lines split paragraphs and a single line break is kept', () => {
    expect(renderTextPostHtml('\n\none\ntwo\n \n\nthree\n')).toBe('<p>one<br>two</p><p>three</p>')
    expect(renderTextPostHtml('one\r\ntwo\r\n\r\nthree')).toBe('<p>one<br>two</p><p>three</p>')
    expect(renderTextPostHtml(' \n ')).toBe('')
  })

  test('links a web address, escaped, over http or https', () => {
    expect(renderTextPostHtml('See https://example.org/a?b=1&c=2 now')).toBe(
      `<p>See ${link('https://example.org/a?b=1&amp;c=2')} now</p>`,
    )
    expect(renderTextPostHtml('http://example.org\nx')).toBe(`<p>${link('http://example.org')}<br>x</p>`)
  })

  test('leaves the punctuation and the bracket around an address out of it', () => {
    expect(renderTextPostHtml('Read https://example.org/a.')).toBe(
      `<p>Read ${link('https://example.org/a')}.</p>`,
    )
    expect(renderTextPostHtml('(see https://example.org/a).')).toBe(
      `<p>(see ${link('https://example.org/a')}).</p>`,
    )
    expect(renderTextPostHtml('https://example.org/a_(b)')).toBe(
      `<p>${link('https://example.org/a_(b)')}</p>`,
    )
    expect(renderTextPostHtml('[https://example.org/a] {https://example.org/b}')).toBe(
      `<p>[${link('https://example.org/a')}] {${link('https://example.org/b')}}</p>`,
    )
    expect(renderTextPostHtml('**https://example.org/a**')).toBe(
      `<p>**${link('https://example.org/a')}**</p>`,
    )
  })

  test('links no other scheme, nor an address that does not parse', () => {
    for (const text of ['javascript:alert(1)', 'ftp://example.org/a', 'data:text/html,x', 'https://%']) {
      expect(renderTextPostHtml(text)).toBe(`<p>${text}</p>`)
    }
  })

  test('links a mentioned handle as written, whatever its case, and no other handle', () => {
    expect(renderTextPostHtml('Hi @Anna@Example.social and @bo@example.org', [ANNA])).toBe(
      `<p>Hi ${annaLink('@Anna@Example.social')} and @bo@example.org</p>`,
    )
  })

  test('a handle inside an address belongs to the address', () => {
    expect(renderTextPostHtml('https://example.org/@anna@example.social', [ANNA])).toBe(
      `<p>${link('https://example.org/@anna@example.social')}</p>`,
    )
  })

  test('reads no markdown', () => {
    expect(renderTextPostHtml('**x** [a](b) # y')).toBe('<p>**x** [a](b) # y</p>')
  })

  test('linkifyHashtags links a typed tag but not a fragment inside a link', () => {
    const html = renderTextPostHtml('On #Running https://example.org/a#running')
    expect(linkifyHashtags(html, hashtagLinks('https://aurboda.example', 'fiddur', ['running']))).toBe(
      '<p>On <a href="https://aurboda.example/u/fiddur?tag=running" class="mention hashtag" rel="tag">#<span>Running</span></a> ' +
        `${link('https://example.org/a#running')}</p>`,
    )
  })
})
