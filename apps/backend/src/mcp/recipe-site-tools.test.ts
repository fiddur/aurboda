import type { RecipeSite } from '@aurboda/api-spec'

import { describe, expect, test, vi } from 'vitest'

import type { RecipeSiteConnections } from '../services/recipes/connection.ts'
import type { RecipeSitesService } from '../services/recipes/sites.ts'
import type { McpServer } from './helpers.ts'

import { registerRecipeSiteTools } from './recipe-site-tools.ts'
import { toolAnnotations } from './tool-annotations.ts'

type ToolHandler = (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>

const ID = '11111111-1111-4111-8111-111111111111'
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

const setup = () => {
  const sites: RecipeSitesService = {
    add: async (_user, url) =>
      url === SITE.origin
        ? { kind: 'listed', site: SITE }
        : { kind: url.startsWith('https:') ? 'too_many' : 'not_allowed' },
    list: async () => [SITE],
    remove: async (_user, id) => id === ID,
    search: vi.fn<RecipeSitesService['search']>(async () => ({ sites: [] })),
    suggestions: async () => [],
    update: async (_user, id, body) => (id === ID ? { ...SITE, ...body } : null),
  }
  const connections: RecipeSiteConnections = {
    callback: async () => '',
    clientDocument: () => null,
    complete: async () => ({ kind: 'auth_failed' }),
    disconnect: async (_user, id) => (id === ID ? SITE : null),
    disconnectAll: async () => undefined,
    readJson: async () => ({ kind: 'not_connected' }),
    start: async (_user, id) =>
      id === ID
        ? { authorize_url: `${SITE.origin}/oauth/authorize`, kind: 'started' }
        : { kind: 'old_byggvir' },
    states: async () => new Map(),
  }
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      void tools.set(name, handler),
  } as unknown as McpServer
  registerRecipeSiteTools(server, 'tester', sites, connections)
  const call = async (name: string, params: Record<string, unknown> = {}) =>
    (await tools.get(name)!(params)).content[0].text
  return { call, sites }
}

describe('MCP recipe site tools', () => {
  test('the reads answer their data', async () => {
    const { call, sites } = setup()
    expect(JSON.parse(await call('list_recipe_sites'))).toEqual({ data: [SITE], success: true })
    expect(JSON.parse(await call('list_recipe_site_suggestions'))).toEqual({ data: [], success: true })
    expect(JSON.parse(await call('search_recipes', { q: 'buns' }))).toEqual({
      data: { sites: [] },
      success: true,
    })
    expect(sites.search).toHaveBeenCalledWith('tester', { q: 'buns' })
  })

  test('add answers the site, or the refusal REST gives', async () => {
    const { call } = setup()
    expect(JSON.parse(await call('add_recipe_site', { url: SITE.origin }))).toMatchObject({ data: SITE })
    expect(await call('add_recipe_site', { url: 'http://x' })).toBe('Only public https addresses can be read')
    expect(await call('add_recipe_site', { url: 'https://new.example' })).toBe(
      'You have 20 recipe sites, which is the most. Remove one first.',
    )
  })

  test('update and remove know an unknown id, and update wants a field', async () => {
    const { call } = setup()
    expect(JSON.parse(await call('update_recipe_site', { id: ID, sort_order: 3 }))).toMatchObject({
      data: { sort_order: 3 },
    })
    expect(await call('update_recipe_site', { id: ID })).toBe('Give at least one field to change')
    expect(await call('update_recipe_site', { id: 'x', name: 'Buns' })).toBe('Recipe site not found')
    expect(JSON.parse(await call('remove_recipe_site', { id: ID }))).toEqual({ success: true })
    expect(await call('remove_recipe_site', { id: 'x' })).toBe('Recipe site not found')
  })

  test('connect answers the address to open, and disconnect the site', async () => {
    const { call } = setup()
    expect(JSON.parse(await call('connect_recipe_site', { id: ID }))).toEqual({
      data: { authorize_url: 'https://byggvir.example/oauth/authorize' },
      success: true,
    })
    expect(await call('connect_recipe_site', { id: 'x' })).toBe(
      'This collection runs an older Byggvir without read-only access.',
    )
    expect(JSON.parse(await call('disconnect_recipe_site', { id: ID }))).toEqual({
      data: SITE,
      success: true,
    })
    expect(await call('disconnect_recipe_site', { id: 'x' })).toBe('Recipe site not found')
  })

  test('are annotated by what they do', () => {
    expect(toolAnnotations('connect_recipe_site')).toMatchObject({ openWorldHint: true, readOnlyHint: false })
    expect(toolAnnotations('disconnect_recipe_site')).toMatchObject({
      destructiveHint: true,
      openWorldHint: true,
    })
    expect(toolAnnotations('search_recipes')).toMatchObject({ openWorldHint: true, readOnlyHint: true })
    expect(toolAnnotations('list_recipe_sites')).toMatchObject({ openWorldHint: false, readOnlyHint: true })
    expect(toolAnnotations('add_recipe_site')).toMatchObject({ openWorldHint: true, readOnlyHint: false })
    expect(toolAnnotations('remove_recipe_site')).toMatchObject({
      destructiveHint: true,
      openWorldHint: true,
    })
  })
})
