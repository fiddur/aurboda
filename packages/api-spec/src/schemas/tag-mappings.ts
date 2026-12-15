/**
 * Tags have been absorbed into activities. Tag definitions have been replaced
 * by activity type definitions. Only tag mapping schemas remain, used by
 * the settings service for Oura programmatic tag naming.
 */

import { z } from 'zod'

import { baseResponseSchema } from './common.ts'

export const setTagMappingBodySchema = z
  .object({
    icon: z.string().optional().meta({
      description:
        'Emoji character, unicode name, or URL (http/https) to an image (SVG/PNG) to use as tag icon. Stored in item_icons under activity:<the activity type the name resolves to>; an empty string clears it.',
    }),
    name: z.string().trim().min(1).meta({
      description:
        'Display name for the tag. The tagged activities move to the activity type of this name, which is created when the user has none yet.',
    }),
    tag_key: z.string().min(1).meta({ description: 'The programmatic tag identifier to map' }),
  })
  .meta({ id: 'SetTagMappingBody' })

export type SetTagMappingBody = z.infer<typeof setTagMappingBodySchema>

export const putTagMappingBodySchema = setTagMappingBodySchema
  .omit({ tag_key: true })
  .meta({ id: 'PutTagMappingBody' })

export type PutTagMappingBody = z.infer<typeof putTagMappingBodySchema>

export const setTagMappingResponseSchema = baseResponseSchema
  .extend({
    mapping: z
      .record(z.string(), z.string())
      .meta({ description: 'Every tag mapping after the change: tag key -> display name' }),
  })
  .meta({ id: 'SetTagMappingResponse' })

export type SetTagMappingResponse = z.infer<typeof setTagMappingResponseSchema>
