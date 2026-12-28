import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'

import type { RecipeSiteRow } from '../../db/recipe-sites.ts'
import type { RecipeSiteConnections, SignedInAnswer } from './connection.ts'

import { byggvirRecipeAddress, createSignedInReader } from './read-signed-in.ts'

const ORIGIN = 'https://byggvir.example'
const RECIPE: unknown = JSON.parse(
  readFileSync(join(import.meta.dirname, '__fixtures__', 'byggvir-complete.json'), 'utf-8'),
)

const setup = (
  answer: SignedInAnswer = { json: RECIPE, kind: 'json' },
  kind: 'byggvir' | 'site' = 'byggvir',
) => {
  const site = { id: 'site', kind, origin: ORIGIN } as RecipeSiteRow
  const readJson = vi.fn<RecipeSiteConnections['readJson']>(async () => answer)
  const read = createSignedInReader({
    listSites: async () => [site],
    readJson,
  })
  return { read, readJson, site }
}

describe('byggvirRecipeAddress', () => {
  test.each([
    [`${ORIGIN}/r/moon-buns`, 'moon-buns'],
    [`${ORIGIN}/r/moon-buns.json?key=k#top`, 'moon-buns'],
    [`${ORIGIN}/r/r%C3%A4k`, 'r%C3%A4k'],
    [`${ORIGIN}/r/a%2Fb`, 'a%2Fb'],
  ])('%s is a recipe', (url, slug) => {
    expect(byggvirRecipeAddress(url)).toEqual({ origin: ORIGIN, slug })
  })

  test.each([
    `${ORIGIN}/`,
    `${ORIGIN}/r/`,
    `${ORIGIN}/r/a/b`,
    `${ORIGIN}/r/../api/recipes`,
    `${ORIGIN}/r/%2e%2e`,
    `${ORIGIN}/api/recipes`,
    'http://byggvir.example/r/moon-buns',
    'nonsense',
  ])('%s is none', (url) => {
    expect(byggvirRecipeAddress(url)).toBeNull()
  })
})

describe('createSignedInReader', () => {
  test('reads the JSON of a recipe at a listed collection', async () => {
    const { read, readJson, site } = setup()
    expect(await read('alice', `${ORIGIN}/r/moon-buns`)).toEqual({
      kind: 'found',
      recipe: expect.objectContaining({
        format: 'byggvir',
        host: 'byggvir.example',
        url: `${ORIGIN}/r/moon-buns`,
      }),
    })
    expect(readJson).toHaveBeenCalledWith('alice', site, '/r/moon-buns.json')
  })

  test('counts the address with and without `www.` as one collection, and asks at the listed one', async () => {
    const { read, readJson, site } = setup()
    expect(await read('alice', 'https://www.byggvir.example/r/moon-buns')).toMatchObject({
      kind: 'found',
      recipe: { host: 'byggvir.example', url: `${ORIGIN}/r/moon-buns` },
    })
    expect(readJson).toHaveBeenCalledWith('alice', site, '/r/moon-buns.json')
  })

  test('asks for nothing elsewhere', async () => {
    const { read, readJson } = setup()
    expect(await read('alice', 'https://other.example/r/moon-buns')).toBeNull()
    expect(await read('alice', `${ORIGIN}/about`)).toBeNull()
    const plain = setup(undefined, 'site')
    expect(await plain.read('alice', `${ORIGIN}/r/moon-buns`)).toBeNull()
    expect(readJson).not.toHaveBeenCalled()
    expect(plain.readJson).not.toHaveBeenCalled()
  })

  test.each(['needs_sign_in', 'not_connected'] as const)('says so when the sign-in is %s', async (kind) => {
    expect(await setup({ kind }).read('alice', `${ORIGIN}/r/moon-buns`)).toEqual({ kind: 'needs_sign_in' })
  })

  test('reads a renamed recipe where its old address leads', async () => {
    const { read, readJson, site } = setup()
    readJson.mockResolvedValueOnce({ kind: 'moved', path: '/r/moon-buns.json' })
    expect(await read('alice', `${ORIGIN}/r/old-buns`)).toMatchObject({
      kind: 'found',
      recipe: { url: `${ORIGIN}/r/moon-buns` },
    })
    expect(readJson.mock.calls).toEqual([
      ['alice', site, '/r/old-buns.json'],
      ['alice', site, '/r/moon-buns.json'],
    ])
  })

  test('follows an old address once, and to a recipe only', async () => {
    const url = `${ORIGIN}/r/old-buns`
    const around = setup({ kind: 'moved', path: '/r/old-buns.json' })
    expect(await around.read('alice', url)).toEqual({ kind: 'failed' })
    expect(around.readJson).toHaveBeenCalledTimes(2)
    const away = setup({ kind: 'moved', path: '/api/me' })
    expect(await away.read('alice', url)).toEqual({ kind: 'failed' })
    expect(away.readJson).toHaveBeenCalledTimes(1)
  })

  test.each<[string, SignedInAnswer, string]>([
    ['has no such recipe', { kind: 'missing' }, 'missing'],
    ['does not answer', { kind: 'failed' }, 'failed'],
    ['answers something else', { json: { id: 1 }, kind: 'json' }, 'failed'],
  ])('tells when the collection %s', async (_, answer, kind) => {
    expect(await setup(answer).read('alice', `${ORIGIN}/r/moon-buns`)).toEqual({ kind })
  })
})
