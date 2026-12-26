import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { getTestDbClient, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { CREATE_LINK_CARDS_TABLE, createLinkCardsApi, type LinkCardRow } from './central-link-cards.ts'

const CONTAINER_TIMEOUT = 120_000

const URL_A = 'https://site.example/a'
const URL_B = 'https://site.example/b'
const at = (day: number) => new Date(Date.UTC(2026, 10, day))

const card = (overrides: Partial<Extract<LinkCardRow, { status: 'card' }>> = {}): LinkCardRow => ({
  description: 'Chewy almond cake',
  fetched_at: at(1),
  image_height: 630,
  image_url: 'https://site.example/a.jpg',
  image_width: 1200,
  site_name: 'Site',
  status: 'card',
  title: 'Almond cake',
  url: URL_A,
  ...overrides,
})

describe('central link cards', () => {
  beforeAll(async () => {
    await startTestDb()
    await getTestDbClient().query(CREATE_LINK_CARDS_TABLE)
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await getTestDbClient().query('TRUNCATE TABLE link_cards')
  })

  const api = createLinkCardsApi(async () => getTestDbClient())

  test('reads several URLs at once and leaves out the unknown ones', async () => {
    const none: LinkCardRow = { fetched_at: at(2), status: 'none', url: URL_B }
    await api.saveLinkCard(card())
    await api.saveLinkCard(none)
    const rows = await api.getLinkCards([URL_A, URL_B, 'https://site.example/unknown'])
    expect(rows.sort((a, b) => a.url.localeCompare(b.url))).toEqual([card(), none])
    expect(await api.getLinkCards([])).toEqual([])
  })

  test('a newer result replaces the row', async () => {
    await api.saveLinkCard({ fetched_at: at(1), status: 'failed', url: URL_A })
    await api.saveLinkCard(card({ fetched_at: at(2) }))
    expect(await api.getLinkCards([URL_A])).toEqual([card({ fetched_at: at(2) })])
    const plain = card({ fetched_at: at(3), image_height: null, image_url: null, image_width: null })
    await api.saveLinkCard(plain)
    expect(await api.getLinkCards([URL_A])).toEqual([plain])
    await api.saveLinkCard({ fetched_at: at(4), status: 'none', url: URL_A })
    expect(await api.getLinkCards([URL_A])).toEqual([{ fetched_at: at(4), status: 'none', url: URL_A }])
  })

  test('a failed fetch keeps the card there was and only moves its fetch time', async () => {
    await api.saveLinkCard(card())
    await api.saveLinkCard({ fetched_at: at(9), status: 'failed', url: URL_A })
    expect(await api.getLinkCards([URL_A])).toEqual([card({ fetched_at: at(9) })])
  })

  test('prunes the rows fetched before the given time', async () => {
    await api.saveLinkCard(card())
    await api.saveLinkCard({ fetched_at: at(20), status: 'none', url: URL_B })
    expect(await api.pruneLinkCards(at(10))).toBe(1)
    expect((await api.getLinkCards([URL_A, URL_B])).map((row) => row.url)).toEqual([URL_B])
  })
})
