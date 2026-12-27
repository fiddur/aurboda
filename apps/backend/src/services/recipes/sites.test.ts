import { describe, expect, test, vi } from 'vitest'

import type { RecipeSiteConnectionState } from '../../db/recipe-site-connections.ts'
import type { NewRecipeSite, RecipeSiteRow } from '../../db/recipe-sites.ts'
import type { GuardedFetch } from '../guarded-fetch.ts'
import type { RecipeSiteConnections, SignedInAnswer } from './connection.ts'

import { createGuardedFetch } from '../guarded-fetch.ts'
import { SafeFetchError } from '../safe-fetch.ts'
import { createUserBudget } from './budget.ts'
import { createRecipeSitesService, type RecipeSitesDb } from './sites.ts'

const ORIGIN = 'https://byggvir.example'
const FIRST_ROW = `${ORIGIN}/api/recipes?limit=1`
const DISCOVERY = `${ORIGIN}/.well-known/oauth-authorization-server`
const CREATED = new Date('2026-12-26T12:00:00Z')

type Connections = Pick<RecipeSiteConnections, 'disconnect' | 'readJson' | 'states'>

const connectionsWith = (
  states: RecipeSiteConnectionState[] = [],
  readJson: RecipeSiteConnections['readJson'] = async () => ({ kind: 'not_connected' }),
) => ({
  disconnect: vi.fn<Connections['disconnect']>(async () => null),
  readJson: vi.fn<Connections['readJson']>(readJson),
  states: async () => new Map(states.map((state) => [state.site_id, state])),
})

type Answers = Record<string, () => Response>

const json = (body: unknown) => () => Response.json(body)
const html = (body: string) => () => new Response(body, { headers: { 'content-type': 'text/html' } })
const status = (code: number) => () => new Response('', { status: code })
const refuse = (code: 'dns' | 'private_address') => () => {
  throw new SafeFetchError('Refused', code)
}

const idOf = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`

const fakeDb = (rows: RecipeSiteRow[], imported = new Map<string, string>()): RecipeSitesDb => ({
  delete: async (_user, id) => {
    const at = rows.findIndex((row) => row.id === id)
    if (at >= 0) rows.splice(at, 1)
    return at >= 0
  },
  foodItemIdsByUrlKey: async (_user, urlKeys) =>
    new Map([...imported].filter(([urlKey]) => urlKeys.includes(urlKey))),
  getById: async (_user, id) => rows.find((row) => row.id === id) ?? null,
  getByOrigin: async (_user, origin) => rows.find((row) => row.origin === origin) ?? null,
  insert: async (_user, site) => {
    const row = siteRow(rows.length + 1, site)
    rows.push(row)
    return row
  },
  list: async () => rows,
  unlistedHosts: async () => [{ host: 'old.example:8443', last_fetched_at: CREATED, recipe_count: 2 }],
  update: async (_user, id, patch) => {
    const row = rows.find((known) => known.id === id)
    return row ? Object.assign(row, patch) : null
  },
})

const siteRow = (n: number, site: Partial<NewRecipeSite> = {}): RecipeSiteRow => ({
  created_at: CREATED,
  host: 'byggvir.example',
  id: idOf(n),
  kind: 'byggvir',
  name: 'Byggvir',
  origin: ORIGIN,
  search_kind: 'byggvir',
  sort_order: n,
  ...site,
})

const setup = (
  answers: Answers,
  rows: RecipeSiteRow[] = [],
  limit = 30,
  connections: Connections = connectionsWith(),
) => {
  let time = 0
  const now = () => time
  const fetch = vi.fn<GuardedFetch>(async (url) => {
    const respond = answers[String(url)]
    if (!respond) throw new Error(`No answer from ${String(url)}`)
    return respond()
  })
  const imported = new Map<string, string>()
  const service = createRecipeSitesService({
    budget: createUserBudget({ limit, now, windowMs: 60_000 }),
    connections,
    db: fakeDb(rows, imported),
    fetchJson: fetch,
    fetchPage: fetch,
    now,
  })
  return { fetch, imported, pass: (ms: number) => (time += ms), rows, service }
}

describe('adding a recipe site', () => {
  const PAGE = { [`${ORIGIN}/`]: html('<title> Moon  kitchen </title>') }

  test('a Byggvir is known by the JSON of a recipe', async () => {
    const { fetch, rows, service } = setup({
      ...PAGE,
      [FIRST_ROW]: json({ recipes: [{ slug: 'moon-buns' }] }),
      [`${ORIGIN}/r/moon-buns.json`]: json({ format: 'byggvir-recipe' }),
    })
    expect(await service.add('a', `${ORIGIN}/r/moon-buns?key=k#top`)).toEqual({
      kind: 'added',
      site: {
        connection: { connected: false, needs_sign_in: false },
        created_at: CREATED.toISOString(),
        host: 'byggvir.example',
        id: idOf(1),
        kind: 'byggvir',
        name: 'Moon kitchen',
        origin: ORIGIN,
        search_kind: 'byggvir',
        sort_order: 1,
      },
    })
    expect(rows).toHaveLength(1)
    expect(fetch.mock.calls.map(([, init]) => init?.headers)).toEqual(
      fetch.mock.calls.map(() =>
        expect.objectContaining({ 'User-Agent': 'Aurboda/1.0 (+https://aurboda.net; recipe reader)' }),
      ),
    )
  })

  test('an empty Byggvir is known by its discovery document', async () => {
    const empty = { ...PAGE, [FIRST_ROW]: json({ recipes: [] }) }
    const own = setup({ ...empty, [DISCOVERY]: json({ issuer: ORIGIN }) })
    expect(await own.service.add('a', ORIGIN)).toMatchObject({ site: { kind: 'byggvir' } })
    const foreign = setup({ ...empty, [DISCOVERY]: json({ issuer: 'https://login.example' }) })
    expect(await foreign.service.add('a', ORIGIN)).toMatchObject({ site: { kind: 'site' } })
  })

  test.each<[string, Answers]>([
    ['has no such API', { [FIRST_ROW]: status(404) }],
    ['cannot be reached there', {}],
    ['answers something else', { [FIRST_ROW]: json({ recipes: 'many' }) }],
    [
      'has recipes in another format',
      {
        [FIRST_ROW]: json({ recipes: [{ slug: 'pie' }] }),
        [`${ORIGIN}/r/pie.json`]: json({ format: 'pie' }),
      },
    ],
  ])('a site that %s is listed without search', async (_, answers) => {
    const { service } = setup({ ...PAGE, ...answers })
    expect(await service.add('a', ORIGIN)).toMatchObject({
      kind: 'added',
      site: { kind: 'site', name: 'Moon kitchen', search_kind: null },
    })
  })

  test('the name is what the site calls itself, else its title, else the host', async () => {
    const nameFor = async (page: string) => {
      const result = await setup({ [`${ORIGIN}/`]: html(page) }).service.add('a', ORIGIN)
      return 'site' in result ? result.site.name : result.kind
    }
    expect(await nameFor('<title>Home</title><meta property="og:site_name" content="Kitchen">')).toBe(
      'Kitchen',
    )
    expect(await nameFor('<title>Home</title>')).toBe('Home')
    expect(await nameFor('<p>Hello</p>')).toBe('byggvir.example')
    expect(await nameFor(`<title>${'a'.repeat(200)}</title>`)).toHaveLength(80)
  })

  test('a site that only adds or drops www. is listed where its recipes are', async () => {
    const www = 'https://www.byggvir.example'
    const moved = (to: string) => () => new Response(null, { headers: { location: to }, status: 301 })
    const answers = {
      [`${ORIGIN}/`]: moved(`${www}/`),
      [`${www}/`]: html('<title>Moon</title>'),
      [`${www}/.well-known/oauth-authorization-server`]: json({ issuer: www }),
      [`${www}/api/recipes?limit=1`]: json({ recipes: [] }),
      [DISCOVERY]: moved(`${www}/.well-known/oauth-authorization-server`),
      [FIRST_ROW]: moved(`${www}/api/recipes?limit=1`),
    }
    expect(await setup(answers).service.add('a', ORIGIN)).toMatchObject({
      kind: 'added',
      site: { host: 'www.byggvir.example', kind: 'byggvir', origin: www },
    })

    const elsewhere = setup({
      'https://shop.example/': html('<title>Shop</title>'),
      [`${ORIGIN}/`]: moved('https://shop.example/'),
    })
    expect(await elsewhere.service.add('a', ORIGIN)).toMatchObject({ site: { origin: ORIGIN } })
  })

  test.each([
    ['https://www.byggvir.example', ORIGIN],
    [ORIGIN, 'https://www.byggvir.example/r/soup'],
  ])('a site listed as %s is not listed again as %s', async (origin, url) => {
    const { fetch, rows, service } = setup({}, [siteRow(1, { origin })], 0)
    expect(await service.add('a', url)).toMatchObject({ kind: 'listed', site: { id: idOf(1), origin } })
    expect(fetch).not.toHaveBeenCalled()
    expect(rows).toHaveLength(1)
  })

  test('a site that was listed under www. while it was read is answered as it is', async () => {
    const www = 'https://www.byggvir.example'
    const rows = [siteRow(1, { origin: www })]
    const known = fakeDb(rows)
    let lists = 0
    const db = { ...known, list: async () => (lists++ === 0 ? [] : rows) }
    const fetch: GuardedFetch = async (url) =>
      String(url) === `${ORIGIN}/`
        ? new Response(null, { headers: { location: `${www}/` }, status: 301 })
        : html('')()
    const service = createRecipeSitesService({
      budget: { take: () => true },
      connections: connectionsWith(),
      db,
      fetchJson: fetch,
      fetchPage: fetch,
    })
    expect(await service.add('a', ORIGIN)).toMatchObject({ kind: 'listed', site: { id: idOf(1) } })
  })

  test('a site already listed is answered as it is, without asking it', async () => {
    const { fetch, service } = setup({}, [siteRow(1)], 0)
    expect(await service.add('a', `${ORIGIN}/r/soup`)).toMatchObject({
      kind: 'listed',
      site: { id: idOf(1) },
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  test('a new site is refused at twenty, unasked and uncounted, but a listed one is answered', async () => {
    const full = Array.from({ length: 20 }, (_, n) =>
      siteRow(1, { host: `s${n}.example`, origin: `https://s${n}.example` }),
    )
    const { fetch, rows, service } = setup(PAGE, full, 1)
    expect(await service.add('a', ORIGIN)).toEqual({ kind: 'too_many' })
    expect(await service.add('a', 'https://s3.example')).toMatchObject({ kind: 'listed' })
    expect(fetch).not.toHaveBeenCalled()
    rows.pop()
    expect(await service.add('a', ORIGIN)).toMatchObject({ kind: 'added' })
    expect(rows).toHaveLength(20)
  })

  test('a site is refused when the list was filled while it was read', async () => {
    const rows = Array.from({ length: 19 }, (_, n) => siteRow(1, { origin: `https://s${n}.example` }))
    const { service } = setup(
      {
        [`${ORIGIN}/`]: () => {
          rows.push(siteRow(1, { origin: 'https://meanwhile.example' }))
          return new Response('')
        },
      },
      rows,
    )
    expect(await service.add('a', ORIGIN)).toEqual({ kind: 'too_many' })
  })

  test.each<[string, Answers]>([
    ['does not answer', {}],
    ['answers an error', { [`${ORIGIN}/`]: status(500) }],
    ['is not found in DNS', { [`${ORIGIN}/`]: refuse('dns') }],
  ])('a site that %s is refused as unreadable', async (_, answers) => {
    const { rows, service } = setup(answers)
    expect(await service.add('a', ORIGIN)).toEqual({ kind: 'unreadable' })
    expect(rows).toEqual([])
  })

  test('only public https addresses without credentials are allowed', async () => {
    const { fetch, service } = setup({ [`${ORIGIN}/`]: refuse('private_address') })
    for (const url of [
      'http://byggvir.example',
      'byggvir.example',
      'https://a:b@byggvir.example',
      'ftp://x',
    ]) {
      expect(await service.add('a', url)).toEqual({ kind: 'not_allowed' })
    }
    expect(fetch).not.toHaveBeenCalled()
    expect(await service.add('a', ORIGIN)).toEqual({ kind: 'not_allowed' })

    const guarded = createGuardedFetch()
    const real = createRecipeSitesService({
      budget: { take: () => true },
      connections: connectionsWith(),
      db: fakeDb([]),
      fetchJson: guarded,
      fetchPage: guarded,
    })
    expect(await real.add('a', 'https://127.0.0.1/r/buns')).toEqual({ kind: 'not_allowed' })
  })

  test('a redirect to a private address is refused', async () => {
    const { service } = setup({
      'https://10.0.0.1/': refuse('private_address'),
      [`${ORIGIN}/`]: () => new Response(null, { headers: { location: 'https://10.0.0.1/' }, status: 302 }),
    })
    expect(await service.add('a', ORIGIN)).toEqual({ kind: 'not_allowed' })
  })

  test("takes one use of the person's budget", async () => {
    const { service } = setup(PAGE, [], 1)
    expect(await service.add('a', ORIGIN)).toMatchObject({ kind: 'added' })
    expect(await service.add('a', 'https://other.example')).toEqual({ kind: 'rate_limited' })
    expect(await service.add('b', 'https://other.example')).toEqual({ kind: 'unreadable' })
  })
})

describe('searching the recipe sites', () => {
  const searchOf = (origin: string, q = 'buns') => `${origin}/api/recipes?limit=10&q=${q}`
  const OTHER = 'https://other.example'
  const other = siteRow(2, { host: 'other.example', name: 'Other', origin: OTHER })
  const plain = siteRow(3, { kind: 'site', origin: 'https://plain.example', search_kind: null })
  const buns = json({ recipes: [{ slug: 'moon-buns', title: 'Moon buns' }] })

  test('maps the recipes, and skips what is unusable or not public', async () => {
    const { service } = setup(
      {
        [searchOf(ORIGIN)]: json({
          recipes: [
            {
              description: 'd'.repeat(300),
              image_id: 'img1',
              is_draft: false,
              is_public: true,
              slug: 'moon-buns',
              title: ' Moon buns ',
            },
            { description: null, image_id: null, slug: 'räksmörgås/1', title: 'Fog' },
            { slug: 'private', is_public: false, title: 'Private' },
            { slug: 'draft', is_draft: true, title: 'Draft' },
            { slug: 7, title: 'No slug' },
            { slug: 'untitled' },
            null,
          ],
        }),
      },
      [siteRow(1)],
    )
    expect(await service.search('a', { q: 'buns' })).toEqual({
      sites: [
        {
          results: [
            {
              description: 'd'.repeat(160),
              image_url: `${ORIGIN}/img/img1.jpg`,
              title: 'Moon buns',
              url: `${ORIGIN}/r/moon-buns`,
              visibility: 'public',
            },
            { title: 'Fog', url: `${ORIGIN}/r/r%C3%A4ksm%C3%B6rg%C3%A5s%2F1`, visibility: 'public' },
          ],
          site: expect.objectContaining({ id: idOf(1), name: 'Byggvir' }),
          status: 'ok',
        },
      ],
    })
  })

  test('takes ten results, however many the site answers', async () => {
    const recipes = Array.from({ length: 14 }, (_, n) => ({ slug: `r${n}`, title: `Recipe ${n}` }))
    const { service } = setup({ [searchOf(ORIGIN)]: json({ recipes }) }, [siteRow(1)])
    const [{ results }] = (await service.search('a', { q: 'buns' })).sites
    expect(results.map(({ title }) => title)).toEqual(recipes.slice(0, 10).map(({ title }) => title))
  })

  test('skips a recipe and drops a picture whose address is too long to open', async () => {
    const long = 'ä'.repeat(400)
    const { service } = setup(
      {
        [searchOf(ORIGIN)]: json({
          recipes: [
            { slug: long, title: 'Long' },
            { image_id: long, slug: 'pie', title: 'Pie' },
          ],
        }),
      },
      [siteRow(1)],
    )
    const [{ results }] = (await service.search('a', { q: 'buns' })).sites
    expect(results).toEqual([{ title: 'Pie', url: `${ORIGIN}/r/pie`, visibility: 'public' }])
  })

  test('one site that fails does not hide the others, in the order of the list', async () => {
    const { service } = setup({ [searchOf(ORIGIN)]: status(500), [searchOf(OTHER)]: buns }, [
      siteRow(1),
      plain,
      other,
    ])
    const { rate_limited, sites } = await service.search('a', { q: 'buns' })
    expect(sites.map(({ results, site, status: s }) => [site.name, s, results.length])).toEqual([
      ['Byggvir', 'failed', 0],
      ['Other', 'ok', 1],
    ])
    expect(rate_limited).toBeUndefined()
  })

  test('searches only the named site, and nothing for one that is unknown or not searched', async () => {
    const { fetch, service } = setup({ [searchOf(OTHER)]: buns }, [siteRow(1), other, plain])
    const named = await service.search('a', { q: 'buns', site_id: other.id })
    expect(named.sites.map(({ site }) => site.name)).toEqual(['Other'])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await service.search('a', { q: 'buns', site_id: plain.id })).toEqual({ sites: [] })
    expect(await service.search('a', { q: 'buns', site_id: idOf(9) })).toEqual({ sites: [] })
  })

  test('keeps an answer for five minutes, per person and whatever the case, but not a failure', async () => {
    const answers: Answers = { [searchOf(ORIGIN)]: buns }
    const { fetch, pass, service } = setup(answers, [siteRow(1), other])
    await service.search('a', { q: 'buns' })
    expect(fetch).toHaveBeenCalledTimes(2)
    answers[searchOf(OTHER, 'BUNS')] = buns
    const again = await service.search('a', { q: 'BUNS' })
    expect(again.sites.map((site) => site.status)).toEqual(['ok', 'ok'])
    expect(fetch).toHaveBeenCalledTimes(3)
    await service.search('b', { q: 'buns' })
    expect(fetch).toHaveBeenCalledTimes(5)
    pass(5 * 60_000)
    await service.search('a', { q: 'buns' })
    expect(fetch).toHaveBeenCalledTimes(7)
  })

  test('marks what is in the foods, also in an answer kept from before it was', async () => {
    const { fetch, imported, service } = setup({ [searchOf(ORIGIN)]: buns }, [siteRow(1)])
    const found = async () => (await service.search('a', { q: 'buns' })).sites[0].results[0].food_item_id
    expect(await found()).toBeUndefined()
    imported.set(`${ORIGIN}/r/moon-buns`, 'food')
    expect(await found()).toBe('food')
    imported.clear()
    expect(await found()).toBeUndefined()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  test('takes one use of the budget however many sites it asks, and none when all is kept', async () => {
    const { fetch, service } = setup(
      { [searchOf(ORIGIN)]: buns, [searchOf(OTHER)]: buns, [searchOf(ORIGIN, 'soup')]: buns },
      [siteRow(1), other],
      2,
    )
    await service.search('a', { q: 'buns' })
    await service.search('a', { q: 'buns' })
    await service.search('a', { q: 'soup', site_id: idOf(1) })
    expect(fetch).toHaveBeenCalledTimes(3)

    const spent = await service.search('a', { q: 'soup' })
    expect(spent.rate_limited).toBe(true)
    expect(spent.sites.map((site) => site.status)).toEqual(['ok', 'failed'])
    expect(await service.search('a', { q: 'buns' })).not.toHaveProperty('rate_limited')
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  test('without a site to search nothing is asked or counted', async () => {
    const { service } = setup({}, [plain], 0)
    expect(await service.search('a', { q: 'buns' })).toEqual({ sites: [] })
  })
})

describe('searching a collection the person has signed in to', () => {
  const PATH = '/api/recipes?limit=10&q=buns'
  const PUBLIC = [{ slug: 'moon-buns', title: 'Moon buns' }]
  const ALL = [
    ...PUBLIC,
    { is_public: false, slug: 'secret', title: 'Secret buns' },
    { is_draft: true, is_public: false, slug: 'idea', title: 'Buns idea' },
  ]
  const signedIn = (overrides: Partial<RecipeSiteConnectionState> = {}): RecipeSiteConnectionState => ({
    connected_at: CREATED,
    needs_sign_in: false,
    site_id: idOf(1),
    ...overrides,
  })
  const publicAnswer: Answers = { [`${ORIGIN}${PATH}`]: json({ recipes: PUBLIC }) }
  const summaryOf = async (service: ReturnType<typeof setup>['service']) => {
    const [{ results, site, status: s }] = (await service.search('a', { q: 'buns' })).sites
    return { needs: site.connection?.needs_sign_in, status: s, titles: results.map(({ title }) => title) }
  }

  test('finds the private recipes and drafts, and says which they are', async () => {
    const connections = connectionsWith([signedIn()], async () => ({ json: { recipes: ALL }, kind: 'json' }))
    const { fetch, rows, service } = setup({}, [siteRow(1)], 30, connections)
    const [{ results, site, status: s }] = (await service.search('a', { q: 'buns' })).sites
    expect(results.map(({ title, visibility }) => [title, visibility])).toEqual([
      ['Moon buns', 'public'],
      ['Secret buns', 'private'],
      ['Buns idea', 'draft'],
    ])
    expect(s).toBe('ok')
    expect(site.connection).toEqual({
      connected: true,
      connected_at: CREATED.toISOString(),
      needs_sign_in: false,
    })
    expect(connections.readJson).toHaveBeenCalledWith('a', rows[0], PATH)
    expect(fetch).not.toHaveBeenCalled()
  })

  test('finds the public ones and says so when the sign-in stops working, then does not try it', async () => {
    const states = [signedIn()]
    const connections = connectionsWith(states, async () => {
      states[0] = signedIn({ needs_sign_in: true })
      return { kind: 'needs_sign_in' }
    })
    const { fetch, pass, service } = setup(publicAnswer, [siteRow(1)], 30, connections)
    const ended = { needs: true, status: 'needs_sign_in', titles: ['Moon buns'] }
    expect(await summaryOf(service)).toEqual(ended)
    expect(await summaryOf(service)).toEqual(ended)
    expect(fetch).toHaveBeenCalledTimes(1)
    pass(5 * 60_000)
    expect(await summaryOf(service)).toEqual(ended)
    expect(connections.readJson).toHaveBeenCalledTimes(1)
  })

  test.each<SignedInAnswer>([{ kind: 'failed' }, { kind: 'moved', path: '/login' }])(
    'is failed when the signed-in search is answered with %o',
    async (answer) => {
      const connections = connectionsWith([signedIn()], async () => answer)
      const { fetch, service } = setup(publicAnswer, [siteRow(1)], 30, connections)
      expect(await summaryOf(service)).toEqual({ needs: false, status: 'failed', titles: [] })
      expect(fetch).not.toHaveBeenCalled()
    },
  )

  test('an answer kept from before a sign-in, a sign-out or a new sign-in is not used', async () => {
    const states: RecipeSiteConnectionState[] = []
    const connections = connectionsWith(states, async () => ({ json: { recipes: ALL }, kind: 'json' }))
    const { fetch, service } = setup(publicAnswer, [siteRow(1)], 30, connections)
    expect((await summaryOf(service)).titles).toHaveLength(1)
    states.push(signedIn())
    expect((await summaryOf(service)).titles).toHaveLength(3)
    expect((await summaryOf(service)).titles).toHaveLength(3)
    expect(connections.readJson).toHaveBeenCalledTimes(1)
    states.pop()
    expect((await summaryOf(service)).titles).toHaveLength(1)
    states.push(signedIn({ connected_at: new Date(CREATED.getTime() + 1) }))
    expect((await summaryOf(service)).titles).toHaveLength(3)
    expect(connections.readJson).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('the list of recipe sites', () => {
  test('tells who is signed in, for collections only', async () => {
    const state = { connected_at: CREATED, needs_sign_in: true, site_id: idOf(1) }
    const rows = [siteRow(1), siteRow(2), siteRow(3, { kind: 'site', search_kind: null })]
    const { service } = setup({}, rows, 30, connectionsWith([state]))
    expect((await service.list('a')).map(({ connection }) => connection)).toEqual([
      { connected: true, connected_at: CREATED.toISOString(), needs_sign_in: true },
      { connected: false, needs_sign_in: false },
      undefined,
    ])
    expect(await service.update('a', idOf(1), { name: 'Buns' })).toMatchObject({
      connection: { connected: true },
    })
    expect(await service.add('a', ORIGIN)).toMatchObject({ site: { connection: { connected: true } } })
  })

  test('signs out of a site before removing it', async () => {
    const connections = connectionsWith()
    const { rows, service } = setup({}, [siteRow(1)], 30, connections)
    connections.disconnect.mockImplementation(async () => {
      expect(rows).toHaveLength(1)
      return null
    })
    expect(await service.remove('a', idOf(1))).toBe(true)
    expect(connections.disconnect).toHaveBeenCalledWith('a', idOf(1))
    expect(rows).toEqual([])
  })

  test('updates and removes by id, and knows no other id', async () => {
    const { rows, service } = setup({}, [siteRow(1)])
    expect(await service.update('a', idOf(1), { name: 'Buns' })).toMatchObject({ name: 'Buns' })
    expect(await service.update('a', 'nonsense', { name: 'Buns' })).toBeNull()
    expect(await service.remove('a', 'nonsense')).toBe(false)
    expect(await service.remove('a', idOf(1))).toBe(true)
    expect(rows).toEqual([])
  })

  test('suggests the hosts recipes came from', async () => {
    expect(await setup({}).service.suggestions('a')).toEqual([
      {
        host: 'old.example:8443',
        last_used_at: CREATED.toISOString(),
        origin: 'https://old.example:8443',
        recipe_count: 2,
      },
    ])
  })
})
