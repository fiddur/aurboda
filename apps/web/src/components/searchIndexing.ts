import { searchIndexingKinds, type SearchIndexing, type SearchIndexingKind } from '@aurboda/api-spec'

import type { SaveStatus } from './SaveStatusIndicator'

const SWITCH_TEXT: Record<SearchIndexingKind, { label: string; hint: string }> = {
  articles: { hint: 'Your public articles and the list of them.', label: 'Articles' },
  challenges: { hint: 'Your public challenges.', label: 'Challenges' },
  dashboards: { hint: 'Your public shared dashboards.', label: 'Dashboards' },
  exercises: { hint: 'Your public shared exercises.', label: 'Exercises' },
  posts: {
    hint: 'Your other public posts, such as shared activities, auto-shared ones included.',
    label: 'Posts',
  },
  profile: { hint: 'It lists your public posts and dashboards.', label: 'Profile page' },
}

export interface SearchIndexingSwitch {
  kind: SearchIndexingKind
  label: string
  hint: string
  on: boolean
}

/** The switches in the order the settings page shows them; a kind missing from the settings is off. */
export const searchIndexingSwitches = (stored: Partial<SearchIndexing> | undefined): SearchIndexingSwitch[] =>
  searchIndexingKinds.map((kind) => ({ kind, ...SWITCH_TEXT[kind], on: stored?.[kind] ?? false }))

export type SaveOutcome = { ok: true } | { ok: false; error: string }

export interface AfterSave {
  /** `undefined` leaves the status line as it is. */
  status: SaveStatus | undefined
  store: boolean
  refetch: boolean
  failedSinceFlip: boolean
}

/**
 * What a finished save does to the status line and the stored settings. Saves run one at a time; while
 * another is queued, its ticked switch must neither snap back to this answer nor to a refetch. An
 * error stays shown until the user flips a switch again.
 */
export const afterSave = (
  outcome: SaveOutcome,
  { failedSinceFlip, now, queued }: { failedSinceFlip: boolean; now: Date; queued: boolean },
): AfterSave => {
  if (!outcome.ok) {
    return {
      failedSinceFlip: true,
      refetch: !queued,
      status: { error: outcome.error, status: 'error' },
      store: false,
    }
  }
  if (queued) return { failedSinceFlip, refetch: false, status: undefined, store: false }
  return {
    failedSinceFlip,
    refetch: false,
    status: failedSinceFlip ? undefined : { status: 'saved', time: now },
    store: true,
  }
}
