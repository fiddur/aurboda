import type { RecipeSite, RecipeSiteConnection } from '@aurboda/api-spec'

import type { RecipeSiteConnectionState } from '../../db/recipe-site-connections.ts'
import type { RecipeSiteRow } from '../../db/recipe-sites.ts'

const connectionOf = (state: RecipeSiteConnectionState | undefined): RecipeSiteConnection =>
  state
    ? { connected: true, connected_at: state.connected_at.toISOString(), needs_sign_in: state.needs_sign_in }
    : { connected: false, needs_sign_in: false }

export const toRecipeSite = (row: RecipeSiteRow, state?: RecipeSiteConnectionState): RecipeSite => ({
  ...row,
  ...(row.kind === 'byggvir' && { connection: connectionOf(state) }),
  created_at: row.created_at.toISOString(),
})

const withoutWww = (origin: string): string => origin.replace('://www.', '://')

export const isSameSite = (origin: string, other: unknown): boolean =>
  typeof other === 'string' && withoutWww(other) === withoutWww(origin)

/** A collection may answer with and without `www.`; an address counts as either, the exact one first. */
export const listedAs = (sites: RecipeSiteRow[], origin: string): RecipeSiteRow | undefined =>
  sites.find((site) => site.origin === origin) ?? sites.find((site) => isSameSite(origin, site.origin))
