import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'

import { createGuardedFetch, type GuardedFetch } from '../guarded-fetch.ts'
import { SafeFetchError } from '../safe-fetch.ts'
import { addressReached, readRecipe } from './read.ts'

const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, '__fixtures__', name), 'utf-8')

const PAGE = 'https://byggvir.example/r/moon-buns'
const JSON_ADDRESS = `${PAGE}.json`
const ALTERNATE = '<link rel="alternate" type="application/json" href="/r/moon-buns.json">'

const answer =
  (body: string | null, type: string, init: ResponseInit = {}) =>
  () =>
    new Response(body, { headers: { 'content-type': type }, ...init })
const html = (body: string) => answer(body, 'text/html; charset=utf-8')
const json = (body: string) => answer(body, 'application/json')
const redirect = (location: string) => () => new Response(null, { headers: { location }, status: 302 })

const web = (answers: Record<string, () => Response>) => {
  const fetch = vi.fn<GuardedFetch>(async (url) => {
    const respond = answers[String(url)]
    if (!respond) throw new Error(`No answer from ${String(url)}`)
    return respond()
  })
  return { fetchJson: fetch, fetchPage: fetch }
}

describe('readRecipe', () => {
  test('follows the page to its Byggvir JSON', async () => {
    const deps = web({ [JSON_ADDRESS]: json(fixture('byggvir-complete.json')), [PAGE]: html(ALTERNATE) })
    expect(await readRecipe(PAGE, deps)).toMatchObject({
      kind: 'found',
      recipe: { format: 'byggvir', nutrition_state: 'full', site_recipe_id: 'abc123', url: PAGE },
    })
    expect(deps.fetchPage.mock.calls[0]?.[1]?.headers).toEqual({
      Accept: 'text/html,application/xhtml+xml,application/json',
      'User-Agent': 'Aurboda/1.0 (+https://aurboda.net; recipe reader)',
    })
  })

  test('takes the picture from the page, since the JSON has none', async () => {
    const page = html(ALTERNATE + fixture('schema-org-nutrition.html'))
    const deps = web({ [JSON_ADDRESS]: json(fixture('byggvir-complete.json')), [PAGE]: page })
    expect(await readRecipe(PAGE, deps)).toMatchObject({
      recipe: { format: 'byggvir', image_url: 'https://byggvir.example/img/cloud.jpg' },
    })
  })

  test('reads a pasted JSON address', async () => {
    const deps = web({ [JSON_ADDRESS]: json(fixture('byggvir-complete.json')) })
    expect(await readRecipe(JSON_ADDRESS, deps)).toMatchObject({ kind: 'found', recipe: { url: PAGE } })
  })

  test('uses the markup when the Byggvir JSON has no usable numbers', async () => {
    const page = html(ALTERNATE + fixture('schema-org-nutrition.html'))
    const deps = web({ [JSON_ADDRESS]: json(fixture('byggvir-incomplete.json')), [PAGE]: page })
    expect(await readRecipe(PAGE, deps)).toMatchObject({
      byggvir_has_no_numbers: true,
      recipe: { format: 'schema_org', nutrition_state: 'main_only' },
    })
  })

  test('prefers the Byggvir read when neither has numbers', async () => {
    const page = html(ALTERNATE + fixture('schema-org-no-nutrition.html'))
    const deps = web({ [JSON_ADDRESS]: json(fixture('byggvir-incomplete.json')), [PAGE]: page })
    expect(await readRecipe(PAGE, deps)).toMatchObject({
      recipe: { format: 'byggvir', nutrition_state: 'none', title: 'Fog soup' },
    })
  })

  test.each([
    ['is not Byggvir', json('{"id":1}')],
    ['is broken', json('{')],
    ['is missing', answer('', 'text/html', { status: 404 })],
    ['cannot be reached', undefined],
  ])('uses the markup when the linked JSON %s', async (_, linked) => {
    const page = html(ALTERNATE + fixture('schema-org-graph.html'))
    const deps = web({ [PAGE]: page, ...(linked && { [JSON_ADDRESS]: linked }) })
    const result = await readRecipe(PAGE, deps)
    expect(result).toMatchObject({ recipe: { title: 'Graph gratin' } })
    expect(result).not.toHaveProperty('byggvir_has_no_numbers')
  })

  test('tries the next JSON link when the first is not a Byggvir recipe', async () => {
    const other = '<link rel="alternate" type="application/json" href="/wp-json/posts/1">'
    const deps = web({
      'https://byggvir.example/wp-json/posts/1': json('{"id":1}'),
      [JSON_ADDRESS]: json(fixture('byggvir-complete.json')),
      [PAGE]: html(other + ALTERNATE),
    })
    expect(await readRecipe(PAGE, deps)).toMatchObject({ recipe: { format: 'byggvir' } })
  })

  test('starts no further JSON link once the links have taken ten seconds', async () => {
    const other = '<link rel="alternate" type="application/json" href="/wp-json/posts/1">'
    let clock = 0
    const deps = web({
      'https://byggvir.example/wp-json/posts/1': () => {
        clock += 10_000
        return json('{"id":1}')()
      },
      [JSON_ADDRESS]: json(fixture('byggvir-complete.json')),
      [PAGE]: html(other + ALTERNATE + fixture('schema-org-nutrition.html')),
    })
    expect(await readRecipe(PAGE, { ...deps, now: () => clock })).toMatchObject({
      recipe: { format: 'schema_org' },
    })
    expect(deps.fetchJson).not.toHaveBeenCalledWith(JSON_ADDRESS, expect.anything())
  })

  test('follows a redirect and stores the address it ended at', async () => {
    const short = 'https://short.example/x'
    const deps = web({
      'https://recipes.example/lemon': html(fixture('schema-org-nutrition.html')),
      [short]: redirect('https://recipes.example/lemon'),
    })
    expect(await readRecipe(short, deps)).toMatchObject({
      recipe: {
        host: 'recipes.example',
        image_url: 'https://recipes.example/img/cloud.jpg',
        url: 'https://recipes.example/lemon',
      },
    })
  })

  test.each([
    [
      'keeps a private key the redirect dropped',
      'https://a.example/r/old?key=k1',
      'https://a.example/r/new',
      'https://a.example/r/new?key=k1',
    ],
    [
      'leaves the key the redirect set',
      'https://a.example/r/old?key=k1',
      'https://a.example/r/new?key=k2',
      'https://a.example/r/new?key=k2',
    ],
    [
      'gives no key to another host',
      'https://a.example/r/old?key=k1',
      'https://b.example/r/new',
      'https://b.example/r/new',
    ],
    [
      'is the given address without a redirect',
      'https://a.example/r/x',
      'https://a.example/r/x',
      'https://a.example/r/x',
    ],
  ])('the address reached %s', (_, given, reached, expected) => {
    expect(addressReached(given, reached)).toBe(expected)
  })

  test('reads a page in the charset it names', async () => {
    const markup = '<script type="application/ld+json">{"@type":"Recipe","name":"Kn\u00E4ck"}</script>'
    const page = () =>
      new Response(Buffer.from(markup, 'latin1'), {
        headers: { 'content-type': 'text/html; charset=latin1' },
      })
    expect(await readRecipe(PAGE, web({ [PAGE]: page }))).toMatchObject({ recipe: { title: 'Knäck' } })
  })

  test('refuses anything but a public https address, before any request', async () => {
    const fetch = createGuardedFetch()
    for (const url of [
      'nonsense',
      'http://site.example/',
      'https://user:pass@site.example/',
      'https://127.0.0.1/',
      'https://[::1]/',
      'file:///etc/passwd',
    ]) {
      expect(await readRecipe(url, { fetchJson: fetch, fetchPage: fetch })).toEqual({ kind: 'not_allowed' })
    }
  })

  test('refuses a redirect to a private address', async () => {
    const guarded = createGuardedFetch()
    const fetchPage: GuardedFetch = async (url) =>
      String(url) === PAGE ? redirect('https://10.0.0.1/')() : guarded(url)
    expect(await readRecipe(PAGE, { fetchJson: guarded, fetchPage })).toEqual({ kind: 'not_allowed' })
  })

  test('unreadable: a server error, another type, a redirect loop, no answer, a DNS failure', async () => {
    const readPage = (page: () => Response) => readRecipe(PAGE, web({ [PAGE]: page }))
    const unreadable = { kind: 'unreadable' }
    expect(await readPage(answer('', 'text/html', { status: 500 }))).toEqual(unreadable)
    expect(await readPage(answer('%PDF', 'application/pdf'))).toEqual(unreadable)
    expect(await readPage(redirect(PAGE))).toEqual(unreadable)
    expect(await readRecipe(PAGE, web({}))).toEqual(unreadable)
    const noHost: GuardedFetch = async () => {
      throw new SafeFetchError('Host did not resolve', 'dns')
    }
    expect(await readRecipe(PAGE, { fetchJson: noHost, fetchPage: noHost })).toEqual(unreadable)
  })

  test.each([404, 410])('missing when the site answers %i', async (status) => {
    const deps = web({ [PAGE]: answer('<h1>Not found</h1>', 'text/html', { status }) })
    expect(await readRecipe(PAGE, deps)).toEqual({ kind: 'missing' })
  })

  test('no recipe on a plain page, or in other JSON', async () => {
    expect(await readRecipe(PAGE, web({ [PAGE]: html('<p>Hello</p>') }))).toEqual({ kind: 'no_recipe' })
    expect(await readRecipe(PAGE, web({ [PAGE]: json('{"a":1}') }))).toEqual({ kind: 'no_recipe' })
  })
})
