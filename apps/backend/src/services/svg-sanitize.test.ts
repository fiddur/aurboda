import sharp from 'sharp'
import { describe, expect, test } from 'vitest'

import { sanitizeSvg } from './svg-sanitize.ts'

const svg = (content: string, attributes = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10"${attributes}>${content}</svg>`

const RECT = '<rect id="r" width="5" height="5"/>'

const PNG = 'data:image/png;base64,iVBORw0KGgo='

describe('sanitizeSvg', () => {
  test.each([
    ['an inline script', `<script>alert(1)</script>${RECT}`, /<script|alert/i],
    ['an external script', `<script xlink:href="https://evil.example/x.js"/>${RECT}`, /<script|evil/i],
    ['event handlers', '<rect id="r" width="5" onclick="alert(1)" onmouseover="alert(2)"/>', /\son\w+=/i],
    [
      'foreignObject and its content',
      `<foreignObject><iframe src="https://evil.example"></iframe><img src="x" onerror="alert(1)"/></foreignObject>${RECT}`,
      /foreignObject|iframe|<img|evil/i,
    ],
    [
      'links',
      `<a href="https://evil.example" xlink:href="https://evil.example">${RECT}</a>`,
      /<a[\s>]|evil/i,
    ],
    [
      'animation',
      `<rect id="r"><animate attributeName="x"/><set attributeName="href" to="x"/><animateTransform/><animateMotion><mpath href="#r"/></animateMotion></rect>`,
      /<animate|<set|<mpath/i,
    ],
  ])('removes %s', async (_name, content, forbidden) => {
    const out = await sanitizeSvg(svg(content))

    expect(out).toContain('id="r"')
    expect(out).not.toMatch(forbidden)
  })

  test('removes event handlers from the root', async () => {
    expect(await sanitizeSvg(svg(RECT, ' onload="alert(1)"'))).not.toMatch(/\son\w+=/i)
  })

  test.each([
    'javascript:alert(1)',
    'https://evil.example/a.svg#x',
    '//evil.example/a.png',
    'data:text/html;base64,PHNjcmlwdD4=',
    'data:image/svg+xml;base64,PHN2Zz4=',
  ])('removes a reference to %s', async (url) => {
    const out = await sanitizeSvg(
      svg(`${RECT}<use href="${url}"/><use xlink:href="${url}"/><image href="${url}" xlink:href="${url}"/>`),
    )

    expect(out).toContain('<rect')
    expect(out).not.toMatch(/href=/i)
  })

  test('keeps references within the document and embedded raster pictures', async () => {
    const out = await sanitizeSvg(
      svg(`<defs>${RECT}</defs><use href="#r"/><use xlink:href="#r"/><image href="${PNG}"/>`),
    )

    expect(out).toContain('<use href="#r"')
    expect(out).toContain('<use xlink:href="#r"')
    expect(out).toContain(`<image href="${PNG}"`)
  })

  test('keeps static drawing', async () => {
    const out = await sanitizeSvg(
      svg(
        `<style>.a{fill:red}</style>
        <defs>
          <linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient>
          <clipPath id="c">${RECT}</clipPath>
          <filter id="f"><feGaussianBlur stdDeviation="1"/></filter>
        </defs>
        <rect class="a" style="opacity:0.5" fill="url(#g)" clip-path="url(#c)" filter="url(#f)"/>
        <text x="1">Hi</text>`,
      ),
    )

    for (const kept of [
      'xmlns="http://www.w3.org/2000/svg"',
      'viewBox="0 0 10 10"',
      '.a{fill:red}',
      '<linearGradient id="g"',
      '<stop offset="0"',
      '<clipPath id="c"',
      '<filter id="f"',
      '<feGaussianBlur stdDeviation="1"',
      'style="opacity:0.5"',
      'Hi</text>',
    ]) {
      expect(out).toContain(kept)
    }
  })

  test.each([
    ['a DOCTYPE', '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/svg11.dtd">'],
    [
      'a DOCTYPE with an internal subset, as Illustrator writes',
      '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/svg11.dtd" [\n<!ENTITY ns_ai "http://ns.adobe.com/ai/">\n]>',
    ],
  ])('drops the XML prolog and %s', async (_name, doctype) => {
    const out = await sanitizeSvg(`<?xml version="1.0" encoding="utf-8"?>\n${doctype}\n${svg(RECT)}\n`)

    expect(out).toMatch(/^<svg .*<\/svg>$/s)
    expect(out).toContain('<rect')
  })

  test.each([
    ['a web page', '<html><body>hi</body></html>'],
    ['nothing', ''],
    ['binary garbage', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0xff, 0xfe]).toString('utf8')],
  ])('answers null for %s', async (_name, content) => {
    expect(await sanitizeSvg(content)).toBeNull()
  })

  test('answers an SVG an XML parser can read', async () => {
    const out = await sanitizeSvg(
      svg(
        `<style><![CDATA[g > rect { fill: red } /* & */]]></style><g>${RECT}</g><use xlink:href="#r"/><text>a&#160;b &amp; c</text>`,
      ),
    )

    expect((await sharp(Buffer.from(out!)).metadata()).format).toBe('svg')
  })

  test('gives up on an SVG that keeps the parser busy, without holding up the event loop', async () => {
    let ticks = 0
    const interval = setInterval(() => ticks++, 10)
    const started = performance.now()

    const slow = await sanitizeSvg(svg(`<desc>${'<b/>'.repeat(20_000)}</desc>${RECT}`), { timeoutMs: 300 })
    clearInterval(interval)

    expect(slow).toBeNull()
    expect(performance.now() - started).toBeLessThan(2500)
    expect(ticks).toBeGreaterThan(5)
    expect(await sanitizeSvg(svg(RECT))).toContain('<rect')
  })

  test('answers concurrent calls each with its own SVG', async () => {
    const [first, second] = await Promise.all([
      sanitizeSvg(svg('<rect id="first"/>')),
      sanitizeSvg(svg('<rect id="second"/>')),
    ])

    expect(first).toContain('id="first"')
    expect(first).not.toContain('id="second"')
    expect(second).toContain('id="second"')
  })
})
