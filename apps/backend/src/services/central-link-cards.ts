import type { LinkCard } from '@aurboda/api-spec'

import type { Queryable } from '../db/pool.ts'

/** What reading each linked page gave, one row per normalised URL (`services/link-cards/`). */
export const CREATE_LINK_CARDS_TABLE = `
  CREATE TABLE IF NOT EXISTS link_cards (
    url          TEXT PRIMARY KEY,
    status       TEXT NOT NULL,
    site_name    TEXT,
    title        TEXT,
    description  TEXT,
    image_url    TEXT,
    image_width  INTEGER,
    image_height INTEGER,
    fetched_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`

/**
 * `card`: the page has a preview. `none`: it was read, or refused, and has none. `failed`: no
 * usable answer this time.
 */
export type LinkCardStatus = 'card' | 'failed' | 'none'

export type LinkCardFields = Omit<LinkCard, 'url'>

export type LinkCardResult = ({ status: 'card' } & LinkCardFields) | { status: 'failed' } | { status: 'none' }

export type LinkCardRow = LinkCardResult & { url: string; fetched_at: Date }

export interface LinkCardsApi {
  /** The rows there are for `urls`, in no particular order. */
  getLinkCards: (urls: string[]) => Promise<LinkCardRow[]>
  /**
   * Replaces what is stored for the URL, except that a `failed` result over a `card` keeps the
   * card and only moves `fetched_at`, so a site that is down for a while does not lose it.
   */
  saveLinkCard: (row: LinkCardRow) => Promise<void>
  /** Drops the rows last fetched before `olderThan`. */
  pruneLinkCards: (olderThan: Date) => Promise<number>
}

interface StoredLinkCard {
  url: string
  status: LinkCardStatus
  site_name: string | null
  title: string | null
  description: string | null
  image_url: string | null
  image_width: number | null
  image_height: number | null
  fetched_at: Date
}

const toRow = ({ fetched_at, status, title, url, ...fields }: StoredLinkCard): LinkCardRow => {
  if (status === 'card' && title != null) return { ...fields, fetched_at, status, title, url }
  return { fetched_at, status: status === 'failed' ? 'failed' : 'none', url }
}

const VALUE_COLUMNS = [
  'status',
  'site_name',
  'title',
  'description',
  'image_url',
  'image_width',
  'image_height',
]

const KEEP_CARD = "link_cards.status = 'card' AND EXCLUDED.status = 'failed'"

export const createLinkCardsApi = (getClient: () => Promise<Queryable>): LinkCardsApi => ({
  getLinkCards: async (urls) => {
    if (urls.length === 0) return []
    const client = await getClient()
    const result = await client.query<StoredLinkCard>(
      `SELECT url, ${VALUE_COLUMNS.join(', ')}, fetched_at FROM link_cards WHERE url = ANY($1::text[])`,
      [urls],
    )
    return result.rows.map(toRow)
  },

  pruneLinkCards: async (olderThan) => {
    const client = await getClient()
    const result = await client.query('DELETE FROM link_cards WHERE fetched_at < $1', [olderThan])
    return result.rowCount ?? 0
  },

  saveLinkCard: async (row) => {
    const client = await getClient()
    const card = row.status === 'card' ? row : null
    await client.query(
      `INSERT INTO link_cards (url, ${VALUE_COLUMNS.join(', ')}, fetched_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (url) DO UPDATE SET
         ${VALUE_COLUMNS.map((column) => `${column} = CASE WHEN ${KEEP_CARD} THEN link_cards.${column} ELSE EXCLUDED.${column} END`).join(',\n         ')},
         fetched_at = EXCLUDED.fetched_at`,
      [
        row.url,
        row.status,
        card?.site_name ?? null,
        card?.title ?? null,
        card?.description ?? null,
        card?.image_url ?? null,
        card?.image_width ?? null,
        card?.image_height ?? null,
        row.fetched_at,
      ],
    )
  },
})
