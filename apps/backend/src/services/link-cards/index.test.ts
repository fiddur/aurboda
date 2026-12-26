import type { LinkCard } from '@aurboda/api-spec'

import { afterEach, describe, expect, test, vi } from 'vitest'

import type { LinkCardResult, LinkCardRow } from '../central-link-cards.ts'

import {
  configureLinkCards,
  createLinkCards,
  getLinkCards,
  LINK_CARD_REFRESH_MS,
  LINK_CARD_RETRY_MS,
  MAX_WAITING_LINKS,
  requestLinkCard,
} from './index.ts'

const NOW = new Date('2026-12-01T12:00:00Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const page = (name: string | number) => `https://site.example/${name}`
const post = (name: string | number) => ({ content: `<p><a href="${page(name)}">x</a></p>` })

const card = (url: string): LinkCard => ({
  description: null,
  image_height: null,
  image_url: null,
  image_width: null,
  site_name: 'Site',
  title: `Title of ${url}`,
  url,
})
const { url: _cardUrl, ...FIELDS } = card(page('fetched'))
const FETCHED: LinkCardResult = { ...FIELDS, status: 'card' }

const setup = (rows: LinkCardRow[] = [], fetchCard = vi.fn(async (_url: string) => FETCHED)) => {
  const stored = new Map(rows.map((row) => [row.url, row]))
  const store = {
    getLinkCards: vi.fn(async (urls: string[]) =>
      urls.flatMap((url) => {
        const row = stored.get(url)
        return row ? [row] : []
      }),
    ),
    saveLinkCard: vi.fn(async (row: LinkCardRow) => {
      stored.set(row.url, row)
    }),
  }
  return { fetchCard, linkCards: createLinkCards({ fetchCard, now: () => NOW, store }), store, stored }
}

const fetched = (fetchCard: { mock: { calls: [string][] } }) => fetchCard.mock.calls.map(([url]) => url)
const settled = () => new Promise((resolve) => setImmediate(resolve))

describe('createLinkCards request', () => {
  test('reads and stores an unknown page', async () => {
    const { linkCards, store } = setup()
    await linkCards.request([page('a')])
    await vi.waitFor(() =>
      expect(store.saveLinkCard).toHaveBeenCalledWith({ ...FETCHED, fetched_at: NOW, url: page('a') }),
    )
  })

  test.each([
    ['card', LINK_CARD_REFRESH_MS, false],
    ['card', LINK_CARD_REFRESH_MS + 1, true],
    ['none', LINK_CARD_REFRESH_MS, false],
    ['none', LINK_CARD_REFRESH_MS + 1, true],
    ['failed', LINK_CARD_RETRY_MS, false],
    ['failed', LINK_CARD_RETRY_MS + 1, true],
  ] as const)('a `%s` row read %i ms ago is due: %s', async (status, age, due) => {
    const row: LinkCardRow =
      status === 'card'
        ? { ...card(page('a')), fetched_at: ago(age), status }
        : { fetched_at: ago(age), status, url: page('a') }
    const { fetchCard, linkCards } = setup([row])
    await linkCards.request([page('a')])
    await settled()
    expect(fetched(fetchCard)).toEqual(due ? [page('a')] : [])
  })

  test('does not read a page that was read while the listing looked it up', async () => {
    const { fetchCard, linkCards, store } = setup([{ fetched_at: NOW, status: 'none', url: page('a') }])
    store.getLinkCards.mockResolvedValueOnce([])
    await linkCards.request([page('a')])
    await settled()
    expect(store.getLinkCards).toHaveBeenCalledTimes(2)
    expect(fetchCard).not.toHaveBeenCalled()
  })

  test('reads one page at a time, and none twice while it waits or is being read', async () => {
    const release: (() => void)[] = []
    const fetchCard = vi.fn(
      (_url: string) => new Promise<LinkCardResult>((resolve) => release.push(() => resolve(FETCHED))),
    )
    const { linkCards, store } = setup([], fetchCard as never)
    await linkCards.request([page('a'), page('b'), page('a')])
    await linkCards.request([page('a'), page('b')])
    await settled()
    expect(fetched(fetchCard)).toEqual([page('a')])
    release[0]()
    await vi.waitFor(() => expect(fetched(fetchCard)).toEqual([page('a'), page('b')]))
    release[1]()
    await vi.waitFor(() => expect(store.saveLinkCard).toHaveBeenCalledTimes(2))
    await linkCards.request([page('c')])
    await settled()
    expect(fetched(fetchCard)).toEqual([page('a'), page('b'), page('c')])
  })

  test('drops new URLs while the queue is full', async () => {
    let finish = (_result: LinkCardResult) => {}
    const fetchCard = vi.fn((url: string) =>
      url === page('first')
        ? new Promise<LinkCardResult>((resolve) => (finish = resolve))
        : Promise.resolve(FETCHED),
    )
    const { linkCards } = setup([], fetchCard as never)
    await linkCards.request([page('first')])
    await linkCards.request(Array.from({ length: MAX_WAITING_LINKS + 1 }, (_, i) => page(i)))
    finish(FETCHED)
    await vi.waitFor(() => expect(fetchCard).toHaveBeenCalledTimes(1 + MAX_WAITING_LINKS))
    await new Promise((resolve) => setImmediate(resolve))
    expect(fetched(fetchCard)).not.toContain(page(MAX_WAITING_LINKS))
  })

  test('a failing store or fetch neither rejects nor stops the next page', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetchCard = vi.fn(async (_url: string) => FETCHED)
    fetchCard.mockRejectedValueOnce(new Error('boom'))
    const { linkCards, store } = setup([], fetchCard)
    await linkCards.request([page('a'), page('b')])
    await vi.waitFor(() => expect(store.saveLinkCard).toHaveBeenCalledOnce())
    store.getLinkCards.mockRejectedValueOnce(new Error('down'))
    await expect(linkCards.request([page('c')])).resolves.toBeUndefined()
    warn.mockRestore()
  })
})

describe('createLinkCards attach', () => {
  const row = (name: string, fetched_at = NOW): LinkCardRow => ({
    ...card(page(name)),
    fetched_at,
    status: 'card',
  })

  test('adds the stored cards from one lookup and asks for the missing ones', async () => {
    const { fetchCard, linkCards, store } = setup([
      row('a'),
      { fetched_at: NOW, status: 'none', url: page('none') },
    ])
    const plain = { content: '<p>no link</p>' }
    const items = [post('a'), post('none'), post('new'), plain, post('a')]
    expect(await linkCards.attach(items)).toEqual([
      { ...post('a'), card: card(page('a')) },
      post('none'),
      post('new'),
      plain,
      { ...post('a'), card: card(page('a')) },
    ])
    await settled()
    expect(store.getLinkCards.mock.calls).toEqual([[[page('a'), page('none'), page('new')]], [[page('new')]]])
    expect(fetched(fetchCard)).toEqual([page('new')])
  })

  test('picks each link from the source given for the item', async () => {
    const { fetchCard, linkCards } = setup([row('a')])
    const entries = [post('a'), post('a'), post('new')]
    const sources = [
      { ...post('a'), mentions_me: true, visibility: 'private' },
      { ...post('a'), mentions_me: true, visibility: 'public' },
      { ...post('new'), mentions_me: true, visibility: null },
    ]
    expect(await linkCards.attach(entries, sources)).toEqual([
      post('a'),
      { ...post('a'), card: card(page('a')) },
      post('new'),
    ])
    expect(fetched(fetchCard)).toEqual([])
  })

  test('does not wait for the page', async () => {
    const { linkCards } = setup([], vi.fn(() => new Promise(() => {})) as never)
    expect(await linkCards.attach([post('slow')])).toEqual([post('slow')])
  })

  test('still shows an old card while it is read again', async () => {
    const { fetchCard, linkCards } = setup([row('a', ago(LINK_CARD_REFRESH_MS * 2))])
    expect(await linkCards.cardFor(post('a'))).toEqual(card(page('a')))
    await settled()
    expect(fetched(fetchCard)).toEqual([page('a')])
  })

  test('asks the store nothing when no item has a link', async () => {
    const { linkCards, store } = setup()
    expect(await linkCards.cardFor({ content: '<p>x</p>' })).toBeUndefined()
    expect(store.getLinkCards).not.toHaveBeenCalled()
  })

  test('returns the items without cards when the store fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { linkCards, store } = setup([row('a')])
    store.getLinkCards.mockRejectedValue(new Error('down'))
    expect(await linkCards.attach([post('a')])).toEqual([post('a')])
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})

describe('the configured instance', () => {
  afterEach(() => configureLinkCards(null))

  test('does nothing until one is set', async () => {
    requestLinkCard(post('a'))
    expect(await getLinkCards().attach([post('a')])).toEqual([post('a')])
    expect(await getLinkCards().cardFor(post('a'))).toBeUndefined()
  })

  test('requestLinkCard asks for the link of a post that has one', async () => {
    const { fetchCard, linkCards } = setup()
    configureLinkCards(linkCards)
    requestLinkCard({ content: '<p>no link</p>' })
    requestLinkCard(post('a'))
    await vi.waitFor(() => expect(fetched(fetchCard)).toEqual([page('a')]))
  })
})
