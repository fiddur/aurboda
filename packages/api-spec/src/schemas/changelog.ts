import { z } from 'zod'

import { baseResponseSchema } from './common.ts'

export const CHANGELOG_TITLE_MAX = 80
export const CHANGELOG_TEXT_MAX = 200
export const CHANGELOG_RELEASE_ID_RE = /^\d{4}-\d{2}-\d{2}(\.[2-9])?$/

export const changelogItemSchema = z
  .object({
    link: z.string().nullable().meta({
      description: 'An absolute URL to the page that says more (usually the docs), or null',
      example: 'https://github.com/fiddur/aurboda/blob/main/docs/activitywatch.md',
    }),
    text: z
      .string()
      .nullable()
      .meta({ description: 'At most one plain-text sentence after the headline, or null' }),
    title: z.string().meta({
      description: 'The headline, without its trailing full stop',
      example: 'ActivityWatch on Android syncs again',
    }),
  })
  .meta({ description: 'One user-facing change in a release', id: 'ChangelogItem' })

export type ChangelogItem = z.infer<typeof changelogItemSchema>

export const changelogReleaseSchema = z
  .object({
    date: z.string().meta({ description: 'The release date (YYYY-MM-DD)', example: '2026-12-03' }),
    id: z.string().meta({
      description:
        'The section id: the release date, with `.2`…`.9` for a further release the same day. Ids sort as plain strings.',
      example: '2026-12-03',
    }),
    items: z.array(changelogItemSchema).meta({ description: 'The changes, most important first' }),
  })
  .meta({ description: 'One release in the changelog', id: 'ChangelogRelease' })

export type ChangelogRelease = z.infer<typeof changelogReleaseSchema>

export const changelogQuerySchema = z
  .object({
    before: z
      .string()
      .regex(CHANGELOG_RELEASE_ID_RE, 'Must be a release id (YYYY-MM-DD, optionally .2–.9)')
      .optional()
      .meta({ description: 'Only releases older than this release id (a previous page’s `next_before`)' }),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(30)
      .meta({ description: 'Max releases to return (1–100, default 30)' }),
  })
  .meta({ description: 'Which page of the changelog to list', id: 'ChangelogQuery' })

export type ChangelogQuery = z.infer<typeof changelogQuerySchema>

export const changelogResponseSchema = baseResponseSchema
  .extend({
    next_before: z.string().nullable().meta({
      description: 'Pass as `before` for the next page; null when no older releases remain',
    }),
    releases: z.array(changelogReleaseSchema).meta({ description: 'Releases, newest first' }),
  })
  .meta({ description: 'What changed in recent Aurboda releases', id: 'ChangelogResponse' })

export type ChangelogResponse = z.infer<typeof changelogResponseSchema>
