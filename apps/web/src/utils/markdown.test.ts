// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'

import { renderMarkdown, renderRemoteMarkdown } from './markdown'

describe('renderRemoteMarkdown', () => {
  it('drops every media tracker vector, not just <img>', () => {
    const html = renderRemoteMarkdown(
      'text ![](https://tracker.example/a.gif)\n\n' +
        '<div style="background-image:url(https://tracker.example/b.png)"></div>\n' +
        '<video poster="https://tracker.example/c.gif"></video><svg><image href="https://tracker.example/d"/></svg>',
    )
    expect(html).not.toContain('tracker.example')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<video')
    expect(html).not.toContain('poster')
    expect(html).not.toContain('style=')
    expect(html).not.toContain('<svg')
    expect(html).toContain('text')
  })

  it('still renders the safe allowlisted formatting and strips scripts', () => {
    const html = renderRemoteMarkdown(
      '**bold** [x](https://example.com)\n\n| a |\n| - |\n| 1 |\n\n<script>alert(1)</script>',
    )
    expect(html).toContain('<strong>bold</strong>')
    expect(html).toContain('href="https://example.com"')
    expect(html).toContain('<table>')
    expect(html).not.toContain('<script')
  })

  it('hardens links with rel=nofollow noopener noreferrer and target=_blank', () => {
    const html = renderRemoteMarkdown('[x](https://example.com)')
    expect(html).toContain('rel="nofollow noopener noreferrer"')
    expect(html).toContain('target="_blank"')
  })

  it('keeps only the known remote classes', () => {
    const html = renderRemoteMarkdown(
      '<p class="modal-overlay"><a class="modal-overlay mention" href="https://x.example/">x</a> ' +
        '<span class="invisible">y</span></p>',
    )
    expect(html).toContain('<p><a class="mention" href="https://x.example/"')
    expect(html).toContain('<span class="invisible">y</span>')
    expect(html).not.toContain('modal-overlay')
  })

  it('drops the language class of fenced code, which nothing styles', () => {
    expect(renderRemoteMarkdown('```js\na\n```')).toBe('<pre><code>a\n</code></pre>\n')
  })

  it('does not leave the link-hardening hook active for renderMarkdown (own content)', () => {
    // renderRemoteMarkdown adds+removes its afterSanitizeAttributes hook within one
    // synchronous call; a later renderMarkdown must not inherit it.
    renderRemoteMarkdown('[peer](https://peer.example)')
    const own = renderMarkdown('[mine](https://example.com)')
    expect(own).not.toContain('nofollow')
  })
})

describe('renderRemoteMarkdown with declared images', () => {
  const mat = 'https://peer.example/api/public/alice/images/mat.webp'
  const declared = [{ url: mat }]
  const imgTags = (html: string): string[] => html.match(/<img[^>]*>/g) ?? []

  it('keeps a declared picture with src, alt, lazy loading and no referrer', () => {
    const html = renderRemoteMarkdown(`Before\n\n![My yoga mat](${mat})\n\nAfter`, declared)
    const [img] = imgTags(html)
    expect(imgTags(html)).toHaveLength(1)
    expect(img).toContain(`src="${mat}"`)
    expect(img).toContain('alt="My yoga mat"')
    expect(img).toContain('loading="lazy"')
    expect(img).toContain('referrerpolicy="no-referrer"')
    expect(html).toContain('Before')
    expect(html).toContain('After')
  })

  it('leaves no <img for an undeclared picture', () => {
    const html = renderRemoteMarkdown(`![a](${mat}) ![b](https://tracker.example/b.gif)`, declared)
    expect(imgTags(html)).toHaveLength(1)
    expect(html).not.toContain('tracker.example')
  })

  it('keeps only src and alt on a raw <img> whose src is declared', () => {
    const html = renderRemoteMarkdown(
      `<img src="${mat}" alt="coffee" onerror="x" srcset="y" style="z" title="t" width="9" height="9" class="c">`,
      declared,
    )
    const [img] = imgTags(html)
    const attributes = [...img.matchAll(/\s([a-z-]+)=/g)].map((match) => match[1]).sort()
    expect(attributes).toEqual(['alt', 'loading', 'referrerpolicy', 'src'])
  })

  it('does not keep a declared data: or javascript: URL', () => {
    const data = 'data:image/png;base64,AAAA'
    const script = 'javascript:alert(1)'
    const html = renderRemoteMarkdown(`![a](${data}) <img src="${script}">`, [{ url: data }, { url: script }])
    expect(html).not.toContain('<img')
  })

  it('does not keep a relative picture', () => {
    expect(renderRemoteMarkdown('![a](/images/a.webp)', [{ url: '/images/a.webp' }])).not.toContain('<img')
  })

  it('matches a declared URL with a space or a non-ASCII character in its path', () => {
    const spaced = 'https://peer.example/images/running shoes.webp'
    const accented = 'https://peer.example/images/kaffe-på-morgonen.webp'
    const html = renderRemoteMarkdown(`![a](<${spaced}>)\n\n![b](${accented})`, [
      { url: spaced },
      { url: accented },
    ])
    expect(imgTags(html)).toHaveLength(2)
  })

  it('drops every media tracker vector even with images declared', () => {
    const html = renderRemoteMarkdown(
      'text ![](https://tracker.example/a.gif)\n\n' +
        '<div style="background-image:url(https://tracker.example/b.png)"></div>\n' +
        '<video poster="https://tracker.example/c.gif"></video><svg><image href="https://tracker.example/d"/></svg>',
      declared,
    )
    expect(html).not.toContain('tracker.example')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<video')
    expect(html).not.toContain('poster')
    expect(html).not.toContain('style=')
    expect(html).not.toContain('<svg')
    expect(html).toContain('text')
  })

  it('does not leak the image rule into a later call', () => {
    renderRemoteMarkdown(`![a](${mat})`, declared)
    expect(renderRemoteMarkdown(`![a](${mat})`)).not.toContain('<img')
    const own = renderMarkdown(`![a](${mat}) [mine](https://example.com)`)
    expect(own).not.toContain('loading=')
    expect(own).not.toContain('nofollow')
    expect(own).toContain('<img')
  })
})

describe('renderMarkdown', () => {
  it('renders GFM markdown to HTML', () => {
    const html = renderMarkdown('**bold** and [a link](https://example.com)')
    expect(html).toContain('<strong>bold</strong>')
    expect(html).toContain('href="https://example.com"')
  })

  it('honours hard line breaks (breaks: true)', () => {
    expect(renderMarkdown('a\nb')).toContain('<br')
  })

  it('strips a <script> tag', () => {
    const html = renderMarkdown('hi <script>alert(1)</script>')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('alert(1)')
  })

  it('strips an event-handler attribute (the stored-XSS vector)', () => {
    const html = renderMarkdown('<img src=x onerror="alert(1)">')
    expect(html).not.toContain('onerror')
  })

  it('strips a javascript: URL', () => {
    const html = renderMarkdown('[x](javascript:alert(1))')
    expect(html.toLowerCase()).not.toContain('javascript:')
  })

  it('keeps a safe inline image', () => {
    expect(renderMarkdown('![alt](https://example.com/a.png)')).toContain('src="https://example.com/a.png"')
  })

  it('drops form controls, so a post cannot render a credential-looking form', () => {
    const html = renderMarkdown(
      '<form action="https://evil"><input name="pw"><select><option>a</option></select>' +
        '<textarea>t</textarea><button>go</button></form>',
    )
    for (const tag of ['<form', '<input', '<select', '<textarea', '<button']) expect(html).not.toContain(tag)
  })

  it('drops inline styles and <style> blocks', () => {
    const html = renderMarkdown(
      '<div style="color:red">styled div</div>\n\n<style>body{display:none}</style>',
    )
    expect(html).not.toContain('style=')
    expect(html).not.toContain('<style')
    expect(html).not.toContain('display:none')
    expect(html).toContain('styled div')
  })

  it('keeps an image only from an http(s) URL', () => {
    const dataImg = renderMarkdown('![pic](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)')
    expect(dataImg).not.toContain('data:')
    expect(dataImg).toContain('alt="pic"')
    expect(renderMarkdown('<img src="/api/logout" alt="r">')).not.toContain('src=')
    expect(renderMarkdown('<img srcset="data:image/png;base64,AAAA 1x" alt="s">')).not.toContain('data:')
    expect(renderMarkdown('![http](http://example.com/a.png)')).toContain('src="http://example.com/a.png"')
  })

  it('keeps links working, mailto included', () => {
    const html = renderMarkdown('[web](https://example.com) [mail](mailto:a@example.com)')
    expect(html).toContain('href="https://example.com"')
    expect(html).toContain('href="mailto:a@example.com"')
  })

  it('keeps only the known classes and the language of fenced code', () => {
    expect(
      renderMarkdown(
        '<a class="modal-overlay mention" href="https://x.example/">x</a> <b class="modal-overlay">y</b>',
      ),
    ).toBe('<p><a class="mention" href="https://x.example/">x</a> <b>y</b></p>\n')
    expect(renderMarkdown('```js\na\n```')).toBe('<pre><code class="language-js">a\n</code></pre>\n')
  })

  it('does not change what renderRemoteMarkdown keeps', () => {
    renderMarkdown('![pic](data:image/png;base64,AAAA)')
    expect(renderRemoteMarkdown('[x](https://example.com)')).toContain('href="https://example.com"')
  })
})

describe('attachment pictures', () => {
  const id = '3f0c2b1a-9d8e-4f7a-8b6c-5d4e3f2a1b0c'

  it('renders an attachment: image as an <img> carrying the id and no src', () => {
    const html = renderMarkdown(`![A walk](attachment:${id})`)
    expect(html).toContain(`data-attachment-id="${id}"`)
    expect(html).toContain('alt="A walk"')
    expect(html).not.toContain('src=')
  })

  it('lower-cases the id', () => {
    expect(renderMarkdown(`![](attachment:${id.toUpperCase()})`)).toContain(`data-attachment-id="${id}"`)
  })

  it('escapes the alt text', () => {
    const box = document.createElement('div')
    box.innerHTML = renderMarkdown(`![a "quoted" <b>](attachment:${id})`)
    expect(box.querySelector('b')).toBeNull()
    expect(box.querySelector('img')?.getAttribute('alt')).toBe('a "quoted" <b>')
    expect(box.querySelector('img')?.dataset.attachmentId).toBe(id)
  })

  it('gives an attachment: URL that is not a uuid no id', () => {
    expect(renderMarkdown('![x](attachment:not-a-uuid)')).not.toContain('data-attachment-id')
  })

  it('leaves an http image as it was', () => {
    const html = renderMarkdown('![alt](https://example.com/a.png)')
    expect(html).toContain('src="https://example.com/a.png"')
    expect(html).not.toContain('data-attachment-id')
  })

  it('still strips an event handler from a raw <img> with an attachment id', () => {
    const html = renderMarkdown(`<img data-attachment-id="${id}" onerror="alert(1)">`)
    expect(html).not.toContain('onerror')
  })

  it('draws no attachment picture in remote markdown', () => {
    expect(renderRemoteMarkdown(`![x](attachment:${id})`)).not.toContain('<img')
    expect(
      renderRemoteMarkdown(`![x](attachment:${id})`, [{ url: 'https://peer.example/a.png' }]),
    ).not.toContain('<img')
  })
})

describe('handles in markdown', () => {
  const mention = { actor_uri: 'https://aurboda.net/users/delvoriah', handle: '@delvoriah@aurboda.net' }

  it('shows an unresolved handle as plain text, never a mailto link', () => {
    const html = renderMarkdown('Thanks @delvoriah@aurboda.net!')
    expect(html).toBe('<p>Thanks @delvoriah@aurboda.net!</p>\n')
  })

  it('links a mention the post stores to its account', () => {
    expect(renderMarkdown('Thanks @Delvoriah@aurboda.net.', [mention])).toBe(
      '<p>Thanks <a href="https://aurboda.net/users/delvoriah">@Delvoriah@aurboda.net</a>.</p>\n',
    )
  })

  it('applies the same rule to remote markdown, with the link hardened', () => {
    expect(renderRemoteMarkdown('@someone@example.social')).not.toContain('mailto:')
    const html = renderRemoteMarkdown('@delvoriah@aurboda.net', [], [mention])
    expect(html).toContain('href="https://aurboda.net/users/delvoriah"')
    expect(html).toContain('rel="nofollow noopener noreferrer"')
  })

  it('still autolinks a bare e-mail address', () => {
    expect(renderMarkdown('mail delvoriah@aurboda.net')).toContain('href="mailto:delvoriah@aurboda.net"')
  })

  it('leaves a handle in code or a link alone', () => {
    expect(renderMarkdown('`@delvoriah@aurboda.net`', [mention])).toBe(
      '<p><code>@delvoriah@aurboda.net</code></p>\n',
    )
    expect(renderMarkdown('[@delvoriah@aurboda.net](https://example.org)', [mention])).toBe(
      '<p><a href="https://example.org">@delvoriah@aurboda.net</a></p>\n',
    )
  })
})
