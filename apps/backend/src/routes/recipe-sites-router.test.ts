import type { RecipeSite } from '@aurboda/api-spec'
import type { RequestHandler } from 'express'

import express from 'express'
import supertest from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import type { RecipeSiteConnections } from '../services/recipes/connection.ts'
import type { RecipeSitesService } from '../services/recipes/sites.ts'

import { createRecipeSitesRouter } from './recipe-sites-router.ts'

const ID = '11111111-1111-4111-8111-111111111111'
const MISSING = '99999999-9999-4999-8999-999999999999'
const SITE: RecipeSite = {
  created_at: '2026-12-26T12:00:00.000Z',
  host: 'byggvir.example',
  id: ID,
  kind: 'byggvir',
  name: 'Byggvir',
  origin: 'https://byggvir.example',
  search_kind: 'byggvir',
  sort_order: 0,
}

const auth: RequestHandler = (req, res, next) => {
  if (req.headers['x-anonymous']) return void res.status(401).end()
  req.user = 'tester'
  next()
}

const CLIENT = {
  client_id: 'https://aurboda.example/api/recipe-sites/oauth/client.json',
  client_name: 'Aurboda',
  client_uri: 'https://aurboda.example',
  grant_types: ['authorization_code'],
  redirect_uris: ['https://aurboda.example/api/recipe-sites/oauth/callback'],
  response_types: ['code'],
  scope: 'recipes:read',
  token_endpoint_auth_method: 'none',
}

const setup = (
  overrides: Partial<RecipeSitesService> = {},
  connectionOverrides: Partial<RecipeSiteConnections> = {},
) => {
  const connections: RecipeSiteConnections = {
    callback: vi.fn(async () => '/recipe-sites?site_code=c&site_state=s'),
    clientDocument: () => CLIENT,
    complete: vi.fn<RecipeSiteConnections['complete']>(async () => ({ kind: 'connected', site: SITE })),
    disconnect: async (_user, id) => (id === ID ? SITE : null),
    disconnectAll: async () => undefined,
    readJson: async () => ({ kind: 'not_connected' }),
    start: vi.fn<RecipeSiteConnections['start']>(async (_user, id) =>
      id === ID
        ? { authorize_url: `${SITE.origin}/oauth/authorize`, kind: 'started' }
        : { kind: 'not_found' },
    ),
    states: async () => new Map(),
    ...connectionOverrides,
  }
  const sites: RecipeSitesService = {
    add: vi.fn<RecipeSitesService['add']>(async () => ({ kind: 'added', site: SITE })),
    list: async () => [SITE],
    remove: async (_user, id) => id === ID,
    search: vi.fn<RecipeSitesService['search']>(async () => ({
      sites: [{ results: [], site: SITE, status: 'failed' }],
    })),
    suggestions: async () => [],
    update: async (_user, id, body) => (id === ID ? { ...SITE, ...body } : null),
    ...overrides,
  }
  const server = express()
  server.use(express.json())
  server.use('/recipe-sites', createRecipeSitesRouter(auth, sites, connections))
  return { api: supertest(server), connections, sites }
}

describe('/recipe-sites', () => {
  test('lists the sites and the suggestions', async () => {
    const { api } = setup()
    expect((await api.get('/recipe-sites')).body).toEqual({ data: [SITE], success: true })
    expect((await api.get('/recipe-sites/suggestions')).body).toEqual({ data: [], success: true })
  })

  test('adds a site: 201 when new, 200 when it was listed', async () => {
    const { api, sites } = setup()
    const added = await api.post('/recipe-sites').send({ url: ' https://byggvir.example/r/buns ' })
    expect(added.status).toBe(201)
    expect(added.body).toEqual({ data: SITE, success: true })
    expect(sites.add).toHaveBeenCalledWith('tester', 'https://byggvir.example/r/buns')
    const known = setup({ add: async () => ({ kind: 'listed', site: SITE }) })
    expect((await known.api.post('/recipe-sites').send({ url: 'https://byggvir.example' })).status).toBe(200)
  })

  test.each([
    ['not_allowed', 400],
    ['rate_limited', 429],
    ['too_many', 409],
    ['unreadable', 502],
  ] as const)('refuses a site that is %s', async (kind, status) => {
    const { api } = setup({ add: async () => ({ kind }) })
    const res = await api.post('/recipe-sites').send({ url: 'https://byggvir.example' })
    expect(res.status).toBe(status)
    expect(res.body).toEqual({ error: expect.any(String), success: false })
  })

  test('searches for three characters or more', async () => {
    const { api, sites } = setup()
    const res = await api.get('/recipe-sites/search').query({ q: ' buns ', site_id: ID })
    expect(res.body.data.sites[0].status).toBe('failed')
    expect(sites.search).toHaveBeenCalledWith('tester', { q: 'buns', site_id: ID })
    expect((await api.get('/recipe-sites/search').query({ q: 'bu ' })).status).toBe(400)
    expect((await api.get('/recipe-sites/search').query({ q: 'buns', site_id: 'x' })).status).toBe(400)
  })

  test('updates and removes a site, and answers 404 for an unknown id', async () => {
    const { api } = setup()
    const renamed = await api.patch(`/recipe-sites/${ID}`).send({ name: 'Buns' })
    expect(renamed.body).toEqual({ data: { ...SITE, name: 'Buns' }, success: true })
    expect((await api.patch(`/recipe-sites/${ID}`).send({})).status).toBe(400)
    expect((await api.patch(`/recipe-sites/${MISSING}`).send({ sort_order: 1 })).status).toBe(404)
    expect((await api.delete(`/recipe-sites/${ID}`)).body).toEqual({ success: true })
    expect((await api.delete(`/recipe-sites/${MISSING}`)).status).toBe(404)
  })
})

describe('signing in to a collection', () => {
  test('starts at the approval page, and signs out', async () => {
    const { api, connections } = setup()
    const started = await api.post(`/recipe-sites/${ID}/connect`)
    expect(started.body).toEqual({
      data: { authorize_url: 'https://byggvir.example/oauth/authorize' },
      success: true,
    })
    expect(connections.start).toHaveBeenCalledWith('tester', ID)
    expect((await api.post(`/recipe-sites/${MISSING}/connect`)).status).toBe(404)
    expect((await api.post(`/recipe-sites/${ID}/disconnect`)).body).toEqual({ data: SITE, success: true })
    expect((await api.post(`/recipe-sites/${MISSING}/disconnect`)).status).toBe(404)
  })

  test('says which address a collection has to be listed by', async () => {
    const { api } = setup(
      {},
      { start: async () => ({ isTwin: false, issuer: 'https://moon.example', kind: 'other_address' }) },
    )
    const refused = await api.post(`/recipe-sites/${ID}/connect`)
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain('calls itself https://moon.example')
  })

  test('the callback needs no login and sends the browser on to the page', async () => {
    const { api, connections } = setup()
    const res = await api.get('/recipe-sites/oauth/callback?code=c&state=s&iss=i').set('x-anonymous', '1')
    expect(res.status).toBe(302)
    expect(res.headers.location).toBe('/recipe-sites?site_code=c&site_state=s')
    expect(connections.callback).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'c', iss: 'i', state: 's' }),
    )
  })

  test('is finished by the signed-in user', async () => {
    const { api, connections } = setup()
    const body = { code: 'c', state: 's' }
    expect((await api.post('/recipe-sites/oauth/complete').send(body)).body).toEqual({
      data: SITE,
      success: true,
    })
    expect(connections.complete).toHaveBeenCalledWith('tester', 'c', 's')
    expect((await api.post('/recipe-sites/oauth/complete').send({ code: 'c' })).status).toBe(400)
    const anonymous = await api.post('/recipe-sites/oauth/complete').set('x-anonymous', '1').send(body)
    expect(anonymous.status).toBe(401)
  })

  test.each([
    ['invalid_state', 400],
    ['wrong_user', 403],
    ['not_found', 404],
    ['auth_failed', 502],
    ['not_configured', 503],
  ] as const)('a sign-in refused as %s says why', async (kind, status) => {
    const { api } = setup({}, { complete: async () => ({ kind }) })
    const res = await api.post('/recipe-sites/oauth/complete').send({ code: 'c', state: 's' })
    expect(res.status).toBe(status)
    expect(res.body).toEqual({ error: expect.any(String), success: false })
  })

  test('serves the client document to anyone, for an hour', async () => {
    const { api } = setup()
    const res = await api.get('/recipe-sites/oauth/client.json').set('x-anonymous', '1')
    expect(res.body).toEqual(CLIENT)
    expect(res.headers['content-type']).toContain('application/json')
    expect(res.headers['cache-control']).toBe('public, max-age=3600')
    const off = setup({}, { clientDocument: () => null })
    expect((await off.api.get('/recipe-sites/oauth/client.json')).status).toBe(503)
  })
})
