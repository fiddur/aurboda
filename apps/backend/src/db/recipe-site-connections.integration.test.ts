import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  deleteRecipeSiteConnection,
  getRecipeSiteConnection,
  listRecipeSiteConnectionStates,
  markRecipeSiteNeedsSignIn,
  type NewRecipeSiteConnection,
  storeRecipeSiteConnection,
  storeRefreshedRecipeSiteTokens,
} from './recipe-site-connections.ts'
import { deleteRecipeSite, insertRecipeSite } from './recipe-sites.ts'

const AT = new Date('2026-12-27T12:00:00Z')
const LATER = new Date('2026-12-27T13:00:00Z')

const connect = async (overrides: Partial<NewRecipeSiteConnection> = {}) => {
  const site = await insertRecipeSite(getTestUser(), {
    host: 'byggvir.example',
    kind: 'byggvir',
    name: 'Byggvir',
    origin: 'https://byggvir.example',
    search_kind: 'byggvir',
  })
  if (!site) throw new Error('The site is already listed')
  const connection: NewRecipeSiteConnection = {
    access_token: 'access',
    client_id: 'client',
    connected_at: AT,
    expires_at: LATER,
    refresh_token: 'refresh',
    revocation_endpoint: 'https://byggvir.example/oauth/revoke',
    scope: 'recipes:read',
    site_id: site.id,
    token_endpoint: 'https://byggvir.example/oauth/token',
    ...overrides,
  }
  await storeRecipeSiteConnection(getTestUser(), connection)
  return connection
}

const stored = (siteId: string) => getRecipeSiteConnection(getTestUser(), siteId)

describe('recipe_site_connections integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, 120_000)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('stores a sign-in, and a new one in its place', async () => {
    const connection = await connect()
    expect(await stored(connection.site_id)).toEqual({ ...connection, needs_sign_in: false })
    await markRecipeSiteNeedsSignIn(getTestUser(), connection.site_id, 'access')

    const bare: NewRecipeSiteConnection = {
      access_token: 'access-2',
      client_id: 'client-2',
      connected_at: LATER,
      scope: 'recipes:read',
      site_id: connection.site_id,
      token_endpoint: 'https://byggvir.example/token',
    }
    await storeRecipeSiteConnection(getTestUser(), bare)
    expect(await stored(connection.site_id)).toEqual({ ...bare, needs_sign_in: false })
  })

  test('stores refreshed tokens only for the refresh token that was used', async () => {
    const { site_id } = await connect()
    const tokens = { access_token: 'access-2', expires_at: LATER, refresh_token: 'refresh-2' }
    await markRecipeSiteNeedsSignIn(getTestUser(), site_id, 'access')
    expect(await storeRefreshedRecipeSiteTokens(getTestUser(), site_id, 'refresh', tokens)).toBe(true)
    expect(await stored(site_id)).toMatchObject({ ...tokens, connected_at: AT, needs_sign_in: false })
    const late = { access_token: 'access-3', refresh_token: 'refresh-3' }
    expect(await storeRefreshedRecipeSiteTokens(getTestUser(), site_id, 'refresh', late)).toBe(false)
    expect(await stored(site_id)).toMatchObject(tokens)
  })

  test('marks a sign-in as ended only while it holds the refused token', async () => {
    const { site_id } = await connect()
    expect(await markRecipeSiteNeedsSignIn(getTestUser(), site_id, 'older')).toBe(false)
    expect(await stored(site_id)).toMatchObject({ needs_sign_in: false })
    expect(await markRecipeSiteNeedsSignIn(getTestUser(), site_id, 'access')).toBe(true)
    expect(await listRecipeSiteConnectionStates(getTestUser())).toEqual([
      { connected_at: AT, needs_sign_in: true, site_id },
    ])
  })

  test('is deleted by itself, answering what it was, and with its site', async () => {
    const { site_id } = await connect()
    expect(await deleteRecipeSiteConnection(getTestUser(), site_id)).toMatchObject({
      refresh_token: 'refresh',
    })
    expect(await deleteRecipeSiteConnection(getTestUser(), site_id)).toBeNull()
    expect(await stored(site_id)).toBeNull()

    await deleteRecipeSite(getTestUser(), site_id)
    const again = await connect()
    await deleteRecipeSite(getTestUser(), again.site_id)
    expect(await stored(again.site_id)).toBeNull()
  })
})
