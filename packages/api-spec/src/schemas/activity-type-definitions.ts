import { z } from 'zod'

import { baseResponseSchema, createDataArrayResponseSchema, displayCategorySchema } from './common.ts'
import { dataSchemaDefinitionSchema } from './data-schema.ts'
import { hasDuplicateTimerIds, TIMER_MAX_PER_TYPE, timerInputSchema, timerSchema } from './timers.ts'

export const activityTypeDefinitionSchema = z
  .object({
    aliases: z
      .array(z.string())
      .optional()
      .meta({ description: 'Lowercase match strings for resolving tags/imports to this type' }),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .meta({ description: 'Hex color for timeline rendering' }),
    data_schema: dataSchemaDefinitionSchema
      .optional()
      .meta({ description: 'Schema defining expected data fields for this activity type' }),
    display_category: displayCategorySchema,
    display_name: z.string().meta({ description: 'Human-readable display name' }),
    icon: z.string().optional().meta({ description: 'Emoji or icon identifier' }),
    is_builtin: z.boolean().meta({
      description:
        'Whether Aurboda seeds this type: the core types, every Health Connect exercise type and the internal ones (calendar_event, music_scrobble, screentime, location_visit). A built-in type cannot be deleted, renamed or merged away',
    }),
    name: z
      .string()
      .regex(/^[a-z][a-z0-9_]*$/)
      .meta({ description: 'Snake_case identifier used as activity_type value' }),
    parent_type: z
      .string()
      .regex(/^[a-z][a-z0-9_]*$/)
      .optional()
      .meta({
        description:
          'Parent activity type name — queries for the parent include activities of this type and all descendants',
      }),
    health_connect_exercise_type: z
      .number()
      .int()
      .optional()
      .meta({ description: 'Health Connect exercise type integer value' }),
    health_connect_record_type: z
      .string()
      .optional()
      .meta({ description: 'Health Connect record type (e.g. ExerciseSessionRecord)' }),
    show_on_timeline: z.boolean().meta({ description: 'Whether to show on the timeline' }),
    timers: z.array(timerSchema).max(TIMER_MAX_PER_TYPE).meta({
      description: "The type's timers with sounds, at most 5; empty when it has none",
    }),
  })
  .meta({ id: 'ActivityTypeDefinition', description: 'Activity type definition with display metadata' })

export type ActivityTypeDefinition = z.infer<typeof activityTypeDefinitionSchema>

export const addActivityTypeDefinitionBodySchema = z
  .object({
    aliases: z
      .array(z.string())
      .optional()
      .meta({ description: 'Lowercase match strings (name is always auto-included)' }),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional()
      .meta({ description: 'Hex color (defaults to #6b7280)' }),
    data_schema: dataSchemaDefinitionSchema
      .optional()
      .meta({ description: 'Schema defining expected data fields' }),
    display_category: displayCategorySchema.optional().meta({
      description:
        'Display category for timeline grouping. Required unless `name` is a built-in catalogue type (`GET /activity-type-catalog`), whose definition then fills in everything left out',
    }),
    display_name: z.string().optional().meta({
      description:
        'Human-readable display name. Required unless `name` is a built-in catalogue type (`GET /activity-type-catalog`), whose definition then fills in everything left out',
    }),
    icon: z.string().optional().meta({ description: 'Emoji or icon identifier' }),
    name: z
      .string()
      .regex(/^[a-z][a-z0-9_]*$/)
      .meta({ description: 'Snake_case identifier (e.g. "sauna", "woodworking")' }),
    parent_type: z
      .string()
      .regex(/^[a-z][a-z0-9_]*$/)
      .optional()
      .meta({ description: 'Optional parent activity type name (must already exist)' }),
    separate_type: z.boolean().optional().meta({
      description:
        'Create the type even when its name is a variant of a built-in type (e.g. `beer`, which is `alcohol` with kind beer); without it such a name is refused with a pointer to the built-in type and data to use',
    }),
    show_on_timeline: z
      .boolean()
      .optional()
      .meta({ description: 'Whether to show on the timeline (defaults to true)' }),
  })
  .meta({ id: 'AddActivityTypeDefinitionBody' })

export type AddActivityTypeDefinitionBody = z.infer<typeof addActivityTypeDefinitionBodySchema>

export const updateActivityTypeDefinitionBodySchema = z
  .object({
    aliases: z
      .array(z.string())
      .optional()
      .meta({ description: 'Replace aliases (name is always auto-included)' }),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional()
      .meta({ description: 'New hex color' }),
    data_schema: dataSchemaDefinitionSchema
      .nullable()
      .optional()
      .meta({ description: 'New data schema (null to clear)' }),
    display_category: displayCategorySchema.optional().meta({ description: 'New display category' }),
    display_name: z.string().optional().meta({ description: 'New display name' }),
    icon: z.string().nullable().optional().meta({ description: 'New icon (null to clear)' }),
    parent_type: z
      .string()
      .regex(/^[a-z][a-z0-9_]*$/)
      .nullable()
      .optional()
      .meta({ description: 'New parent activity type (null to clear)' }),
    show_on_timeline: z.boolean().optional().meta({ description: 'Whether to show on the timeline' }),
    timers: z
      .array(timerInputSchema)
      .max(TIMER_MAX_PER_TYPE)
      .refine((timers) => !hasDuplicateTimerIds(timers), 'Timer ids must be unique')
      .optional()
      .meta({
        description:
          "Replaces the type's whole list of timers (at most 5). Keep each existing timer's id so a widget or card that picked it keeps it; a timer without an id gets a new one",
      }),
  })
  .meta({ id: 'UpdateActivityTypeDefinitionBody' })

export type UpdateActivityTypeDefinitionBody = z.infer<typeof updateActivityTypeDefinitionBodySchema>

export const activityTypeDefinitionsResponseSchema = createDataArrayResponseSchema(
  activityTypeDefinitionSchema,
).meta({ id: 'ActivityTypeDefinitionsResponse' })

export type ActivityTypeDefinitionsResponse = z.infer<typeof activityTypeDefinitionsResponseSchema>

export const activityTypeDefinitionResponseSchema = baseResponseSchema
  .extend({
    data: activityTypeDefinitionSchema.optional(),
  })
  .meta({ id: 'ActivityTypeDefinitionResponse' })

export type ActivityTypeDefinitionResponse = z.infer<typeof activityTypeDefinitionResponseSchema>

const activityTypeNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/)
  .meta({ description: 'Activity type name (snake_case)' })

/** Updates all references (activities, deduction rules). */
export const renameActivityTypeBodySchema = z
  .object({
    new_name: activityTypeNameSchema.meta({ description: 'New snake_case identifier for the activity type' }),
  })
  .meta({ id: 'RenameActivityTypeBody' })

export type RenameActivityTypeBody = z.infer<typeof renameActivityTypeBodySchema>

export const renameActivityTypeResponseSchema = baseResponseSchema
  .extend({
    activities_updated: z
      .number()
      .int()
      .optional()
      .meta({ description: 'Number of activities updated to the new name' }),
    data: activityTypeDefinitionSchema.optional().meta({ description: 'Updated activity type definition' }),
    deduction_rules_updated: z
      .number()
      .int()
      .optional()
      .meta({ description: 'Number of deduction rules updated' }),
  })
  .meta({ id: 'RenameActivityTypeResponse' })

export type RenameActivityTypeResponse = z.infer<typeof renameActivityTypeResponseSchema>

/** All activities are reassigned; aliases are merged; the source definition is deleted. */
export const mergeActivityTypeBodySchema = z
  .object({
    set_data: z.record(z.string(), z.unknown()).optional().meta({
      description:
        'Field values given to every moved activity that has no value for that field yet, e.g. `{ "kind": "beer" }` when merging `beer` into `alcohol`. Only scalar fields of the target\'s data schema; a target of a built-in catalogue name that lacks such a field gets it from the catalogue',
    }),
    source: activityTypeNameSchema.meta({ description: 'Custom activity type to merge away' }),
    target: activityTypeNameSchema.meta({ description: 'Target activity type to merge into' }),
  })
  .meta({ id: 'MergeActivityTypeBody' })

export type MergeActivityTypeBody = z.infer<typeof mergeActivityTypeBodySchema>

export const mergeActivityTypeResponseSchema = baseResponseSchema
  .extend({
    activities_data_set: z
      .number()
      .int()
      .optional()
      .meta({ description: 'Number of moved activities that got a value from `set_data`' }),
    activities_reassigned: z
      .number()
      .int()
      .optional()
      .meta({ description: 'Number of activities moved to the target type' }),
    deduction_rules_updated: z
      .number()
      .int()
      .optional()
      .meta({ description: 'Number of deduction rules updated to reference the target type' }),
    target: activityTypeDefinitionSchema.optional().meta({ description: 'Updated target definition' }),
  })
  .meta({ id: 'MergeActivityTypeResponse' })

export type MergeActivityTypeResponse = z.infer<typeof mergeActivityTypeResponseSchema>
