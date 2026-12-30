import { z } from 'zod'

import type { FitnessScorecardShow } from './dashboard.ts'

import { baseResponseSchema } from './common.ts'

export const SCORECARD_MAX_AREAS = 20
export const SCORECARD_MAX_ROWS = 30
export const SCORECARD_DEFAULT_WINDOW_MONTHS = 12
/** A row scores at most this many points. */
export const SCORECARD_MAX_POINTS = 200
/** A row counts towards its area's score with at most this many points. */
export const SCORECARD_AREA_POINTS_CAP = 125
export const SCORECARD_REMIND_DAYS_DEFAULT = 30
export const SCORECARD_REMIND_DAYS_MAX = 180

const idSchema = z
  .string()
  .regex(/^[a-z0-9_-]{1,40}$/)
  .meta({ description: 'Client-chosen id: lowercase letters, digits, `_` and `-`, at most 40' })

export const scorecardRecordMeasures = ['e1rm', 'max_weight', 'max_time', 'max_reps'] as const

export const scorecardRecordMeasureSchema = z.enum(scorecardRecordMeasures).meta({
  description:
    'e1rm: the best Epley estimate weight × (1 + reps / 30) in kg; max_weight: the heaviest set in kg; max_time: the longest set in seconds; max_reps: the most reps in a set. Warm-up sets are left out',
  id: 'ScorecardRecordMeasure',
})

export type ScorecardRecordMeasure = z.infer<typeof scorecardRecordMeasureSchema>

export const scorecardMetricSourceSchema = z
  .object({
    metric: z.string().trim().min(1).max(50).meta({
      description:
        'Metric name: built-in, custom or a metric catalogue name. Not required to exist: a metric without data gives the row no value',
      example: 'vo2_max',
    }),
    pick: z.enum(['latest', 'best']).default('latest').meta({
      description:
        "`latest` (default): the latest sample in the window; `best`: the best sample in the window, by the row's `better`",
    }),
    sources: z
      .array(z.string().trim().min(1).max(100))
      .min(1)
      .max(20)
      .optional()
      .meta({ description: 'Only samples from these data sources' }),
    type: z.literal('metric'),
  })
  .meta({ description: 'A row value read from a metric', id: 'ScorecardMetricSource' })

export const scorecardRecordSourceSchema = z
  .object({
    exercise_key: z.string().trim().min(1).max(200).optional().meta({
      description:
        'Key of the exercise catalogue entry (search_exercise_catalog); logged sets whose exercise resolves to it count',
      example: 'dead_hang',
    }),
    exercise_name: z.string().trim().min(1).max(200).optional().meta({
      description:
        'A logged exercise name, for exercises the catalogue lacks; matched ignoring case and surrounding spaces',
    }),
    measure: scorecardRecordMeasureSchema,
    type: z.literal('record'),
  })
  .refine((s) => (s.exercise_key === undefined) !== (s.exercise_name === undefined), {
    message: 'Give exactly one of exercise_key and exercise_name',
  })
  .meta({
    description:
      'A row value read from logged strength sets (strength_training and its sub-types): the best of the measure in the window',
    id: 'ScorecardRecordSource',
  })

export const scorecardSourceSchema = z
  .discriminatedUnion('type', [scorecardMetricSourceSchema, scorecardRecordSourceSchema])
  .meta({ description: 'Where a row reads its value', id: 'ScorecardSource' })

export type ScorecardSource = z.infer<typeof scorecardSourceSchema>
export type ScorecardMetricSource = z.infer<typeof scorecardMetricSourceSchema>
export type ScorecardRecordSource = z.infer<typeof scorecardRecordSourceSchema>

export const scorecardLevelSchema = z
  .object({
    female: z.number().optional().meta({ description: 'The level for a user whose sex setting is female' }),
    male: z.number().optional().meta({ description: 'The level for a user whose sex setting is male' }),
    per: z.enum(['height', 'bodyweight']).optional().meta({
      description:
        'Multiply the level by the height in cm (`height`) or the bodyweight in kg (`bodyweight`) at the moment scored',
    }),
    value: z
      .number()
      .optional()
      .meta({ description: 'The level for anyone, or when no level by sex applies' }),
  })
  .refine((l) => l.value !== undefined || l.female !== undefined || l.male !== undefined, {
    message: 'Give at least one of value, female and male',
  })
  .meta({
    description:
      "A level a row's value is compared with: by the user's sex where given, else `value`; optionally relative to height or bodyweight",
    id: 'ScorecardLevel',
  })

export type ScorecardLevel = z.infer<typeof scorecardLevelSchema>

export const scorecardBetters = ['higher', 'lower'] as const

export const scorecardRowSchema = z
  .object({
    better: z
      .enum(scorecardBetters)
      .default('higher')
      .meta({ description: 'Whether a higher (default) or a lower value is better' }),
    id: idSchema,
    minimum: scorecardLevelSchema.optional().meta({
      description: 'A mark shown on the row (`below_minimum`); never part of the score',
    }),
    name: z.string().trim().min(1).max(80),
    paired_source: scorecardSourceSchema.optional().meta({
      description:
        'The right side of a left/right test (`source` is the left), of the same `type`: the row takes the weaker side',
    }),
    reference: scorecardLevelSchema.optional().meta({
      description: 'The value that scores 100 points; without one the row shows its value and scores nothing',
    }),
    remind: z.boolean().optional().meta({
      description: 'Notify before the result this test stands on leaves its window (default true)',
    }),
    remind_days_before: z
      .number()
      .int()
      .min(1)
      .max(SCORECARD_REMIND_DAYS_MAX)
      .optional()
      .meta({
        description: `How many days before the result leaves its window the notification comes (default ${SCORECARD_REMIND_DAYS_DEFAULT}, or a quarter of the window when that is shorter)`,
      }),
    source: scorecardSourceSchema,
    window_months: z
      .number()
      .int()
      .min(1)
      .max(60)
      .default(SCORECARD_DEFAULT_WINDOW_MONTHS)
      .meta({ description: 'How many calendar months back a result counts (default 12)' }),
    zero_at: z.number().optional().meta({
      description:
        'The value that scores 0 points, for a straight line from it to the reference. Default: 0 points at 0 when higher is better; when lower is better, 100 × reference ÷ value',
    }),
  })
  .meta({
    description: 'A test of a scorecard area: a result Aurboda has, scored against a reference',
    id: 'ScorecardRow',
  })

export type ScorecardRow = z.infer<typeof scorecardRowSchema>

/** The lead a row without `remind_days_before` gets: 30 days, or a quarter of the window when that is shorter. */
export const defaultScorecardRemindDays = (window_months: number): number =>
  Math.max(1, Math.min(SCORECARD_REMIND_DAYS_DEFAULT, Math.floor((window_months * 30) / 4)))

export const scorecardRemindDays = (
  row: Pick<ScorecardRow, 'remind_days_before' | 'window_months'>,
): number => row.remind_days_before ?? defaultScorecardRemindDays(row.window_months)

export const scorecardAreaSchema = z
  .object({
    id: idSchema,
    name: z.string().trim().min(1).max(60),
    rows: z.array(scorecardRowSchema).max(SCORECARD_MAX_ROWS),
  })
  .meta({ description: 'An area of fitness and its tests, in order', id: 'ScorecardArea' })

export type ScorecardArea = z.infer<typeof scorecardAreaSchema>

export const scorecardDefinitionSchema = z
  .object({
    areas: z.array(scorecardAreaSchema).max(SCORECARD_MAX_AREAS).meta({
      description: 'The areas in order. Area ids are unique among areas, row ids across the whole scorecard',
    }),
    name: z.string().trim().min(1).max(80).meta({ example: "Galpin's fitness assessment" }),
  })
  .meta({ description: "The user's fitness scorecard: a name and its areas", id: 'ScorecardDefinition' })

export type ScorecardDefinition = z.infer<typeof scorecardDefinitionSchema>
export type ScorecardDefinitionInput = z.input<typeof scorecardDefinitionSchema>

export const scorecardQuerySchema = z
  .object({
    at: z.iso
      .datetime({ offset: true })
      .optional()
      .meta({ description: 'The moment the scorecard is evaluated at (ISO 8601); defaults to now' }),
  })
  .meta({ id: 'ScorecardQuery' })

export type ScorecardQuery = z.infer<typeof scorecardQuerySchema>

export const scorecardMissingSchema = z.enum(['sex', 'height', 'bodyweight']).meta({
  description:
    "What a row's reference or minimum needs and the user has not given: `sex` in the settings, a `height` or a `weight` sample",
  id: 'ScorecardMissing',
})

export type ScorecardMissing = z.infer<typeof scorecardMissingSchema>

const valueFields = {
  at: z
    .string()
    .meta({ description: 'When the result was taken: the sample time or the session start (ISO)' }),
  expires_at: z.string().meta({ description: 'When the result stops counting: `at` + the window (ISO)' }),
  value: z.number(),
}

export const scorecardSideSchema = z
  .object({ ...valueFields, side: z.enum(['left', 'right']) })
  .meta({ description: 'One side of a paired row', id: 'ScorecardSide' })

export type ScorecardSide = z.infer<typeof scorecardSideSchema>

export const scorecardComputedRowSchema = scorecardRowSchema
  .extend({
    at: valueFields.at.optional(),
    below_minimum: z
      .boolean()
      .optional()
      .meta({ description: 'True when the value is on the wrong side of the resolved minimum' }),
    expired: z
      .object({ at: z.string(), value: z.number() })
      .optional()
      .meta({ description: 'With no value in the window: the result from before it that no longer counts' }),
    expires_at: valueFields.expires_at.optional(),
    local_only: z.boolean().optional().meta({
      description:
        'True when the test reads a custom metric or an exercise given by name, which other servers do not have: it can not be part of an assessment challenge',
    }),
    minimum_points: z.number().optional().meta({
      description:
        'The points the minimum would score: where the minimum mark sits on a 0 to 200 points scale',
    }),
    minimum_value: z.number().optional().meta({ description: 'The resolved minimum' }),
    missing: z.array(scorecardMissingSchema).optional(),
    points: z
      .number()
      .optional()
      .meta({ description: '100 at the reference, 0 at the zero point, between 0 and 200, whole' }),
    reference_value: z
      .number()
      .optional()
      .meta({ description: 'The resolved reference: the value that scores 100' }),
    side_difference_percent: z.number().optional().meta({
      description: '|left − right| ÷ the larger of the two × 100, when both sides have a value above 0',
    }),
    sides: z
      .array(scorecardSideSchema)
      .optional()
      .meta({ description: 'The sides of a paired row that have a value' }),
    unit: z.string().optional(),
    value: valueFields.value.optional().meta({
      description: 'The value in the window; for a paired row the weaker side',
    }),
  })
  .meta({
    description: 'A scorecard row with its value and points at the moment evaluated',
    id: 'ScorecardComputedRow',
  })

export type ScorecardComputedRow = z.infer<typeof scorecardComputedRowSchema>

export const scorecardComputedAreaSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    rows: z.array(scorecardComputedRowSchema),
    score: z.number().optional().meta({
      description:
        'The mean of its rows that have points, each counted with at most 125; absent when none has',
    }),
  })
  .meta({ id: 'ScorecardComputedArea' })

export type ScorecardComputedArea = z.infer<typeof scorecardComputedAreaSchema>

export const scorecardSchema = z
  .object({
    areas: z.array(scorecardComputedAreaSchema),
    areas_scored: z.number().int().meta({ description: 'Areas that have a score' }),
    areas_total: z.number().int().meta({ description: 'Areas that have at least one row' }),
    at: z.string().meta({ description: 'The moment evaluated at (ISO)' }),
    created_at: z.string(),
    id: z.string(),
    name: z.string(),
    score: z.number().nullable().meta({
      description: 'The fitness score: the mean of the area scores, whole; null when no area has a score',
    }),
    updated_at: z.string(),
  })
  .meta({
    description:
      "The user's fitness scorecard, each row valued and scored at `at` from the data Aurboda already has",
    id: 'Scorecard',
  })

export type Scorecard = z.infer<typeof scorecardSchema>

export const scorecardResponseSchema = baseResponseSchema
  .extend({
    restorable: z
      .boolean()
      .optional()
      .meta({ description: 'True when the user has no scorecard and a deleted one can be restored' }),
    scorecard: scorecardSchema
      .nullable()
      .optional()
      .meta({ description: 'The computed scorecard; null when the user has none' }),
  })
  .meta({ id: 'ScorecardResponse' })

export type ScorecardResponse = z.infer<typeof scorecardResponseSchema>

export const scorecardTemplateSchema = z
  .object({
    areas: z.array(scorecardAreaSchema),
    description: z.string(),
    id: z.string().meta({ example: 'galpin' }),
    name: z.string(),
    source: z.string().meta({ description: 'Where the tests and levels come from' }),
  })
  .meta({
    description:
      'A built-in scorecard: send its `name` and `areas` to PUT /scorecard (set_scorecard) to use it',
    id: 'ScorecardTemplate',
  })

export type ScorecardTemplate = z.infer<typeof scorecardTemplateSchema>

export const scorecardTemplatesResponseSchema = baseResponseSchema
  .extend({ templates: z.array(scorecardTemplateSchema) })
  .meta({ id: 'ScorecardTemplatesResponse' })

export type ScorecardTemplatesResponse = z.infer<typeof scorecardTemplatesResponseSchema>

export const fitnessScorecardWidgetRowSchema = z
  .object({
    expired: z
      .boolean()
      .optional()
      .meta({ description: 'True when the only result left its window; no `value` then' }),
    id: z.string(),
    name: z.string(),
    points: z.number().optional(),
    unit: z.string().optional(),
    value: z.number().optional(),
  })
  .meta({ description: 'A test as the fitness scorecard card shows it', id: 'FitnessScorecardWidgetRow' })

export const fitnessScorecardWidgetAreaSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    rows: z
      .array(fitnessScorecardWidgetRowSchema)
      .optional()
      .meta({ description: 'Its tests; only with show `tests`' }),
    score: z.number().optional(),
  })
  .meta({ id: 'FitnessScorecardWidgetArea' })

export const fitnessScorecardWidgetDataSchema = z
  .object({
    areas: z
      .array(fitnessScorecardWidgetAreaSchema)
      .optional()
      .meta({ description: 'The areas; only with show `areas` or `tests`' }),
    areas_scored: z.number().int(),
    areas_total: z.number().int(),
    name: z.string(),
    score: z.number().nullable(),
  })
  .meta({
    description: 'What the fitness scorecard card shows, and nothing more',
    id: 'FitnessScorecardWidgetData',
  })

export type FitnessScorecardWidgetRow = z.infer<typeof fitnessScorecardWidgetRowSchema>
export type FitnessScorecardWidgetArea = z.infer<typeof fitnessScorecardWidgetAreaSchema>
export type FitnessScorecardWidgetData = z.infer<typeof fitnessScorecardWidgetDataSchema>

const widgetRow = (row: ScorecardComputedRow): FitnessScorecardWidgetRow => ({
  id: row.id,
  name: row.name,
  ...(row.value !== undefined ? { value: row.value } : {}),
  ...(row.unit !== undefined ? { unit: row.unit } : {}),
  ...(row.points !== undefined ? { points: row.points } : {}),
  ...(row.value === undefined && row.expired ? { expired: true } : {}),
})

export const fitnessScorecardWidgetData = (
  scorecard: Scorecard,
  show: FitnessScorecardShow,
): FitnessScorecardWidgetData => ({
  areas_scored: scorecard.areas_scored,
  areas_total: scorecard.areas_total,
  name: scorecard.name,
  score: scorecard.score,
  ...(show === 'score'
    ? {}
    : {
        areas: scorecard.areas.map((area) => ({
          id: area.id,
          name: area.name,
          ...(area.score !== undefined ? { score: area.score } : {}),
          ...(show === 'tests' ? { rows: area.rows.map(widgetRow) } : {}),
        })),
      }),
})
