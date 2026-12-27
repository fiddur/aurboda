import type { RecipeSite } from '@aurboda/api-spec'
import type { RequestHandler } from 'express'

import express from 'express'
import supertest from 'supertest'
import { describe, expect, test, vi } from 'vitest'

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

const auth: RequestHandler = (req, _res, next) => {
  req.user = 'tester'
  next()
}

const setup = (overrides: Partial<RecipeSitesService> = {}) => {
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
  server.use('/recipe-sites', createRecipeSitesRouter(auth, sites))
  return { api: supertest(server), sites }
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
