import { searchIndexingKinds, type SearchIndexing, type SearchIndexingKind } from '@aurboda/api-spec'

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
