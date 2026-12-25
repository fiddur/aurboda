/**
 * The few objects of Mastodon's client API that a connected app reads and writes statuses with
 * (docs/mastodon-api.md). The names and shapes are Mastodon's, not Aurboda's.
 */
import { z } from 'zod'

import { feedPostMessageMaxLength } from './feed.ts'

export const mastodonErrorSchema = z
  .object({ error: z.string().meta({ description: 'What went wrong, as a sentence' }) })
  .meta({ description: "An error in Mastodon's shape", id: 'MastodonError' })

export type MastodonError = z.infer<typeof mastodonErrorSchema>

export const mastodonAccountSchema = z
  .object({
    acct: z.string().meta({ description: 'The username, with `@host` for a person on another server' }),
    avatar: z.string().meta({ description: 'Picture URL, empty when none is known' }),
    avatar_static: z.string().meta({ description: 'The same as `avatar`' }),
    display_name: z.string().meta({ description: 'Empty when the person has set none' }),
    id: z
      .string()
      .meta({ description: 'The username, or the ActivityPub actor URI for a person on another server' }),
    url: z
      .string()
      .meta({ description: 'The public profile page, or the actor URI for a person on another server' }),
    username: z.string(),
  })
  .meta({ description: 'A person, as Mastodon answers one', id: 'MastodonAccount' })

export type MastodonAccount = z.infer<typeof mastodonAccountSchema>

export const mastodonVisibilities = ['public', 'unlisted', 'private'] as const

export const mastodonStatusSchema = z
  .object({
    account: mastodonAccountSchema,
    content: z.string().meta({ description: 'The text as HTML, as it federates' }),
    created_at: z.string().meta({ description: 'ISO 8601' }),
    edited_at: z.string().nullable().meta({ description: 'ISO 8601, or null when never edited' }),
    id: z.string().meta({
      description:
        '`<username>.<post id>`, or `r.<username>.<entry id>` for a reply from another server that is held under a post of that user',
    }),
    in_reply_to_id: z.string().nullable().meta({
      description: 'The id of the status it answers, or null when it answers none that can be read here',
    }),
    spoiler_text: z.string().meta({ description: 'Always empty' }),
    uri: z.string().meta({ description: 'The ActivityPub object URI' }),
    url: z.string().meta({ description: 'The page of the post' }),
    visibility: z
      .enum(mastodonVisibilities)
      .meta({ description: '`private` is what Aurboda calls `followers`' }),
  })
  .meta({ description: 'A post, as Mastodon answers one', id: 'MastodonStatus' })

export type MastodonStatus = z.infer<typeof mastodonStatusSchema>

export const mastodonContextSchema = z
  .object({
    ancestors: z
      .array(mastodonStatusSchema)
      .meta({ description: 'The posts of this server the status answers, the topmost first; at most 20' }),
    descendants: z.array(mastodonStatusSchema).meta({
      description:
        'The public and unlisted replies held here, each after the one it answers; at most 200, 20 levels deep',
    }),
  })
  .meta({ description: 'What is above and below a status', id: 'MastodonContext' })

export type MastodonContext = z.infer<typeof mastodonContextSchema>

export const mastodonInstanceSchema = z
  .object({
    configuration: z.object({
      statuses: z.object({
        max_characters: z.number().int().meta({ description: 'The longest text a status may have' }),
      }),
    }),
    domain: z.string().meta({ description: "The host in people's handles" }),
    title: z.string(),
    version: z.string().meta({ description: 'The Aurboda version' }),
  })
  .meta({ description: 'This server, as Mastodon answers itself', id: 'MastodonInstance' })

export type MastodonInstance = z.infer<typeof mastodonInstanceSchema>

const TEXT_REFUSED = `status must be a text of 1 to ${feedPostMessageMaxLength} characters`

const statusTextSchema = z
  .string({ error: TEXT_REFUSED })
  .trim()
  .min(1, { error: TEXT_REFUSED })
  .max(feedPostMessageMaxLength, { error: TEXT_REFUSED })
  .meta({ description: 'Plain text. Web addresses, `@user@host` handles and `#hashtags` in it are linked.' })

export const mastodonStatusBodySchema = z
  .object({
    in_reply_to_id: z
      .string({ error: 'in_reply_to_id must be the id of a status' })
      .nullish()
      .meta({ description: 'The id of a public or unlisted status of this server, to answer it' }),
    status: statusTextSchema,
    visibility: z
      .enum(mastodonVisibilities, { error: 'visibility must be public, unlisted or private' })
      .nullish()
      .meta({ description: '`public` when absent. `direct` is refused.' }),
  })
  .meta({ description: 'A status to publish; any other field is ignored', id: 'MastodonStatusBody' })

export type MastodonStatusBody = z.infer<typeof mastodonStatusBodySchema>

export const mastodonStatusEditBodySchema = z
  .object({ status: statusTextSchema })
  .meta({ description: 'The new text of a status; any other field is ignored', id: 'MastodonStatusEditBody' })

export type MastodonStatusEditBody = z.infer<typeof mastodonStatusEditBodySchema>
