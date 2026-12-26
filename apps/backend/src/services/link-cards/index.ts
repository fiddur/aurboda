/**
 * Link preview cards: what the page a post links to says about itself, read by the server and kept
 * per URL in the central `link_cards` table. A post does not store its card; whatever serialises
 * the post picks its link and looks the card up, which is also what asks for a missing or old one.
 */
import type { LinkCard } from '@aurboda/api-spec'

import type { LinkCardResult, LinkCardRow, LinkCardsApi } from '../central-link-cards.ts'

import { type LinkCardSource, previewUrlOf } from './pick-link.ts'

export type { LinkCardSource } from './pick-link.ts'

const HOUR_MS = 60 * 60 * 1000
export const LINK_CARD_RETRY_MS = HOUR_MS
export const LINK_CARD_REFRESH_MS = 7 * 24 * HOUR_MS
export const LINK_CARD_RETENTION_MS = 30 * 24 * HOUR_MS
export const MAX_WAITING_LINKS = 500

export interface LinkCardsDeps {
  store: Pick<LinkCardsApi, 'getLinkCards' | 'saveLinkCard'>
  fetchCard: (url: string) => Promise<LinkCardResult>
  now?: () => Date
}

export interface LinkCards {
  /** Has the URLs that were never read, or too long ago, read in the background. Never rejects. */
  request: (urls: string[]) => Promise<void>
  /**
   * The items, each with the `card` the store has for its link. `sources` are what the links are
   * picked from, one per item, where the items themselves lack what that takes (a serialised
   * timeline entry does not say who the post was addressed to). Never rejects, never waits for a page.
   */
  attach: <T extends LinkCardSource>(
    items: T[],
    sources?: LinkCardSource[],
  ) => Promise<(T & { card?: LinkCard })[]>
  cardFor: (item: LinkCardSource) => Promise<LinkCard | undefined>
}

const cardOf = (row: LinkCardRow | undefined): LinkCard | undefined => {
  if (row?.status !== 'card') return undefined
  const { fetched_at: _fetchedAt, status: _status, ...card } = row
  return card
}

export const createLinkCards = ({ fetchCard, now = () => new Date(), store }: LinkCardsDeps): LinkCards => {
  const waiting = new Set<string>()
  let reading: string | null = null

  const isDue = (row: LinkCardRow | undefined): boolean =>
    row === undefined ||
    now().getTime() - row.fetched_at.getTime() >
      (row.status === 'failed' ? LINK_CARD_RETRY_MS : LINK_CARD_REFRESH_MS)

  const read = async (url: string): Promise<void> => {
    try {
      // A listing that looked its rows up while this page was being read queued it once more.
      if (!isDue((await store.getLinkCards([url]))[0])) return
      const result = await fetchCard(url)
      await store.saveLinkCard({ ...result, fetched_at: now(), url })
    } catch (error) {
      console.warn('⚠️ Link preview could not be read or stored:', error)
    }
  }

  const drain = async (): Promise<void> => {
    if (reading != null) return
    for (const url of waiting) {
      waiting.delete(url)
      reading = url
      await read(url)
    }
    reading = null
  }

  const queueDue = (urls: string[], rows: ReadonlyMap<string, LinkCardRow>): void => {
    for (const url of urls) {
      if (waiting.size >= MAX_WAITING_LINKS) break
      if (url !== reading && isDue(rows.get(url))) waiting.add(url)
    }
    void drain()
  }

  const lookUp = async (urls: string[]): Promise<Map<string, LinkCardRow>> => {
    const unique = [...new Set(urls)]
    if (unique.length === 0) return new Map()
    const rows = new Map((await store.getLinkCards(unique)).map((row) => [row.url, row]))
    queueDue(unique, rows)
    return rows
  }

  const attach: LinkCards['attach'] = async (items, sources) => {
    try {
      const urls = (sources ?? items).map(previewUrlOf)
      const rows = await lookUp(urls.filter((url) => url != null))
      return items.map((item, index) => {
        const url = urls[index]
        const card = url == null ? undefined : cardOf(rows.get(url))
        return card ? { ...item, card } : item
      })
    } catch (error) {
      console.warn('⚠️ Link previews could not be looked up:', error)
      return items
    }
  }

  return {
    attach,
    cardFor: async (item) => (await attach([item]))[0]?.card,
    request: async (urls) => {
      try {
        await lookUp(urls)
      } catch (error) {
        console.warn('⚠️ Link previews could not be asked for:', error)
      }
    },
  }
}

const OFF: LinkCards = {
  attach: async (items) => items,
  cardFor: async () => undefined,
  request: async () => {},
}

let configured: LinkCards = OFF

/** Sets the instance the app uses. Until this is called no post has a card and no page is read. */
export const configureLinkCards = (instance: LinkCards | null): void => {
  configured = instance ?? OFF
}

export const getLinkCards = (): LinkCards => configured

/** Has the page a just stored post links to read in the background, so its first reader sees the card. */
export const requestLinkCard = (post: LinkCardSource): void => {
  if (configured === OFF) return
  const url = previewUrlOf(post)
  if (url != null) void configured.request([url])
}
