import { describe, expect, test } from 'vitest'

import { parseHead, parseSiteName } from './parse-head.ts'

const HTML = 'text/html; charset=utf-8'
const PAGE = 'https://site.example/r/cake'

const parse = (html: string | Uint8Array, contentType: string | null = HTML) =>
  parseHead(typeof html === 'string' ? new TextEncoder().encode(html) : html, contentType, PAGE)

const og = (name: string, content: string) => `<meta property="og:${name}" content="${content}">`

describe('parseHead', () => {
  test('reads the Open Graph tags before any other', () => {
    expect(
      parse(`<!doctype html><html><head>
        <title>Plain</title><meta name="description" content="Plain description">
        <meta name="twitter:title" content="Tw"><meta name="twitter:description" content="Tw d">
        <meta name="twitter:image" content="https://cdn.example/tw.jpg">
        ${og('site_name', 'Bakery')}${og('title', 'Almond cake')}${og('description', 'Chewy')}
        ${og('image', 'https://cdn.example/og.jpg')}${og('image:width', '1200')}${og('image:height', '630')}
        </head><body></body></html>`),
    ).toEqual({
      description: 'Chewy',
      image_height: 630,
      image_url: 'https://cdn.example/og.jpg',
      image_width: 1200,
      site_name: 'Bakery',
      title: 'Almond cake',
    })
  })

  test('falls back to the Twitter tags, by property or name in any case', () => {
    expect(
      parse(`<head><title>Plain</title><META NAME="Twitter:Title" CONTENT="Tw">
        <meta property="twitter:description" content="Tw d">
        <meta name="twitter:image" content="https://cdn.example/tw.jpg"></head>`),
    ).toMatchObject({ description: 'Tw d', image_url: 'https://cdn.example/tw.jpg', title: 'Tw' })
  })

  test('falls back to the title element and the description tag', () => {
    expect(
      parse('<title>\n  Fish &amp; chips\n</title><meta name="description" content="A &quot;recipe&quot;">'),
    ).toEqual({
      description: 'A "recipe"',
      image_height: null,
      image_url: null,
      image_width: null,
      site_name: null,
      title: 'Fish & chips',
    })
  })

  test('is null without a title', () => {
    expect(parse(`<head>${og('description', 'Chewy')}<title> </title></head>`)).toBeNull()
    expect(parse('')).toBeNull()
  })

  test('the first value of a tag wins, and an empty one is no value', () => {
    expect(parse(`${og('title', ' ')}${og('title', 'One')}${og('title', 'Two')}`)?.title).toBe('One')
    expect(parse(`<title>One</title><svg><title>Two</title></svg>`)?.title).toBe('One')
  })

  test('cuts long fields, counting whole characters', () => {
    const card = parse(
      `${og('title', '🎂'.repeat(300))}${og('description', 'd'.repeat(500))}${og('site_name', 's'.repeat(101))}`,
    )
    expect(card?.title).toBe(`${'🎂'.repeat(199)}…`)
    expect(card?.description).toBe(`${'d'.repeat(399)}…`)
    expect(card?.site_name).toBe(`${'s'.repeat(99)}…`)
    expect(parse(og('title', 'x'.repeat(200)))?.title).toBe('x'.repeat(200))
  })

  test('gives plain text: entities decoded, control characters dropped, white space collapsed', () => {
    expect(parse(og('title', 'a&lt;b&gt;\u0000\u0007  c\n\td&nbsp;e'))?.title).toBe('a<b> c d e')
  })

  test('drops the marks that turn the direction of text around', () => {
    expect(parse(og('title', 'safe\u202Egnp.exe\u202C \u2066x\u2069'))?.title).toBe('safegnp.exe x')
  })

  test('resolves a relative picture against the page', () => {
    expect(parse(`<title>x</title>${og('image', '/img/a b.jpg')}`)?.image_url).toBe(
      'https://site.example/img/a%20b.jpg',
    )
  })

  test('prefers the secure picture address', () => {
    expect(
      parse(
        `<title>x</title>${og('image', 'http://cdn.example/a.jpg')}${og('image:secure_url', 'https://cdn.example/a.jpg')}`,
      )?.image_url,
    ).toBe('https://cdn.example/a.jpg')
  })

  test.each([
    'http://cdn.example/a.jpg',
    'data:image/png;base64,AA',
    `https://cdn.example/${'x'.repeat(2000)}`,
  ])('drops the picture %.40s with its size', (src) => {
    expect(
      parse(`<title>x</title>${og('image', src)}${og('image:width', '10')}${og('image:height', '10')}`),
    ).toMatchObject({ image_height: null, image_url: null, image_width: null })
  })

  test.each([
    ['0', '10'],
    ['10', '10001'],
    ['10.5', '10'],
    ['10', 'tall'],
  ])('drops both sides of the size %s by %s', (width, height) => {
    expect(
      parse(
        `<title>x</title>${og('image', '/a.jpg')}${og('image:width', width)}${og('image:height', height)}`,
      ),
    ).toMatchObject({ image_height: null, image_url: 'https://site.example/a.jpg', image_width: null })
  })

  const latin1 = (text: string) => Uint8Array.from(text, (character) => character.charCodeAt(0))

  test('decodes with the charset of the header', () => {
    expect(parse(latin1('<title>Räksmörgås</title>'), 'text/html; Charset="ISO-8859-1"')?.title).toBe(
      'Räksmörgås',
    )
  })

  test('decodes with the charset the page declares when the header has none', () => {
    expect(parse(latin1('<meta charset="iso-8859-1"><title>Räka</title>'), 'text/html')?.title).toBe('Räka')
    expect(
      parse(
        latin1(
          '<meta http-equiv="Content-Type" content="text/html; charset=windows-1252"><title>Räka</title>',
        ),
        'text/html',
      )?.title,
    ).toBe('Räka')
  })

  test('takes UTF-8 for no charset, an unknown one, and a readable claim of UTF-16', () => {
    expect(parse('<title>Räka</title>', null)?.title).toBe('Räka')
    expect(parse('<title>Räka</title>', 'text/html; charset=nonsense')?.title).toBe('Räka')
    expect(parse('<meta charset="utf-16"><title>Räka</title>', 'text/html')?.title).toBe('Räka')
  })

  test('ignores what follows the head', () => {
    expect(parse(`<head><title>x</title></head>${og('title', 'Late')}`)?.title).toBe('x')
    expect(parse(`<title>x</title><body>${og('title', 'Late')}`)?.title).toBe('x')
    expect(parse(`<head></head><body><title>Late</title></body>`)).toBeNull()
  })

  test('is not fooled by tags inside scripts and comments', () => {
    expect(
      parse(`<head><script>"</head><body>"</script><!-- <body> -->${og('title', 'Real')}</head>`)?.title,
    ).toBe('Real')
  })

  test('reads a page that is cut off in the middle of a tag', () => {
    expect(parse(`<head>${og('title', 'Whole')}<meta property="og:description" content="Half a des`)).toEqual(
      {
        description: null,
        image_height: null,
        image_url: null,
        image_width: null,
        site_name: null,
        title: 'Whole',
      },
    )
  })

  test('reads a head longer than one parse step', () => {
    expect(parse(`<head><style>${'a{}'.repeat(20_000)}</style>${og('title', 'Far down')}`)?.title).toBe(
      'Far down',
    )
  })
})

test('the name of a site is its own word for it, else the title of the page', () => {
  const name = (html: string, max = 80) => parseSiteName(new TextEncoder().encode(html), HTML, max)
  expect(name(`<title>Home</title>${og('title', 'Start')}${og('site_name', 'Bakery')}`)).toBe('Bakery')
  expect(name(`<title> Home \n page </title>${og('title', 'Start')}`)).toBe('Home page')
  expect(name('<title>Bakery</title>', 4)).toBe('Bak…')
  expect(name('<p>Hello</p>')).toBeNull()
})
