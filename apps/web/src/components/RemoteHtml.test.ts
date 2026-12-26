// @vitest-environment jsdom
import { h, render } from 'preact'
import { describe, expect, it } from 'vitest'

import { RemoteHtml } from './RemoteHtml'

const shown = (html: string, profile?: 'article' | 'note'): HTMLElement => {
  const box = document.createElement('div')
  render(h(RemoteHtml, { class: 'feed-post-content', html, profile }), box)
  return box.firstElementChild as HTMLElement
}

const link = 'rel="nofollow noopener noreferrer" target="_blank"'

// As the backend's `sanitizeRemoteHtml` stores a Mastodon post.
const stored = (extraClass = '') =>
  `<p><span class="h-card${extraClass}" translate="no">` +
  `<a href="https://social.example/@alice" class="u-url mention${extraClass}" ${link}>@<span>alice</span></a></span> ` +
  `ran &amp; <strong>won</strong> <em>5 &lt; 6</em> ` +
  `<a href="https://social.example/tags/running" class="mention hashtag${extraClass}" ${link}>#<span>running</span></a> ` +
  `<a href="https://news.example/a/long/path?x=1&amp;y=2" ${link} translate="no">` +
  `<span class="invisible">https://</span><span class="ellipsis${extraClass}">news.example/a/long</span>` +
  `<span class="invisible">/path?x=1&amp;y=2</span></a></p>` +
  `<h2>Splits</h2><ol start="3"><li>one</li><li><del>two</del></li></ol><ul><li><b>x</b><i>y</i><s>z</s><u>w</u></li></ul>` +
  `<blockquote><p>quoted</p></blockquote><pre><code>a\n  b</code></pre>` +
  `<p><a href="mailto:a@social.example" ${link}>mail</a> <a href="/tags/run" ${link}>relative</a></p>`

describe('RemoteHtml', () => {
  it('shows what the backend stored byte for byte, in the given container', () => {
    const element = shown(stored())
    expect(element.className).toBe('feed-post-content')
    expect(element.innerHTML).toBe(stored())
  })

  it('takes away only the unknown classes of a post stored before the class list', () => {
    expect(shown(stored(' modal-overlay')).innerHTML).toBe(stored())
  })

  it('leaves an app class off a link, and the attribute off when nothing is left', () => {
    expect(
      shown('<a class="modal-overlay share-dialog-backdrop mention" href="https://x.example/">x</a>')
        .innerHTML,
    ).toBe('<a class="mention" href="https://x.example/">x</a>')
    expect(shown('<p class="modal-overlay"><span class="modal-overlay">x</span></p>').innerHTML).toBe(
      '<p><span>x</span></p>',
    )
  })

  it('keeps the small headings an own challenge comment may have', () => {
    expect(shown('<h5>a</h5><h6>b</h6>').innerHTML).toBe('<h5>a</h5><h6>b</h6>')
  })

  it('drops what the backend never stores', () => {
    const html = shown(
      '<p style="position:fixed" id="x" data-x="1" aria-label="y" onclick="z()">hi</p><img src="https://t.example/p.gif">' +
        '<script>alert(1)</script><a href="javascript:alert(1)">a</a><a href="ftp://t.example/">b</a>',
    ).innerHTML
    expect(html).toBe('<p>hi</p><a>a</a><a>b</a>')
  })

  describe('with the article profile', () => {
    // As the backend's `sanitizeArticleHtml` keeps an article.
    const article = (extraClass = '') =>
      `<h5>Setup</h5><hr><p><img src="https://a.example/images/x.webp" alt="A &quot;walk&quot;" title="t">` +
      `<a href="https://a.example/tags/run" class="mention hashtag${extraClass}" ${link}>#<span>run</span></a></p>` +
      `<table><thead><tr><th scope="col" colspan="2">a</th></tr></thead>` +
      `<tbody><tr><td rowspan="2">1</td><td>2</td></tr></tbody><tfoot><tr><td>3</td></tr></tfoot></table>`

    it('shows an article unchanged except for unknown classes', () => {
      expect(shown(article(), 'article').innerHTML).toBe(article())
      expect(shown(article(' modal-overlay'), 'article').innerHTML).toBe(article())
      expect(shown(stored(), 'article').innerHTML).toBe(stored())
    })

    it('drops a data: picture, as the backend does', () => {
      expect(shown('<img src="data:image/png;base64,AAAA" alt="x">', 'article').innerHTML).toBe(
        '<img alt="x">',
      )
    })

    it('is asked for: a remote post gets no picture or table', () => {
      expect(shown(article()).querySelector('img, table, hr')).toBeNull()
    })
  })

  it('follows a changed post', () => {
    const box = document.createElement('div')
    render(h(RemoteHtml, { class: 'c', html: '<p>one</p>' }), box)
    render(h(RemoteHtml, { class: 'c', html: '<p class="modal-overlay">two</p>' }), box)
    expect(box.innerHTML).toBe('<div class="c"><p>two</p></div>')
  })
})
