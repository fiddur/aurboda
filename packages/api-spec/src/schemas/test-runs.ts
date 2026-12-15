import { z } from 'zod'

import { baseResponseSchema, type DataSource, iso8601DateTimeSchema, queryBooleanSchema } from './common.ts'

export const TEST_RUN_SOURCE: DataSource = 'aurboda_tests'

export const testProtocols = ['reaction-v1'] as const
export type TestProtocol = (typeof testProtocols)[number]

export const testInputs = ['keyboard', 'touch', 'mouse'] as const
export type TestInput = (typeof testInputs)[number]

export const reactionInputs = ['keyboard', 'touch'] as const
export type ReactionInput = (typeof reactionInputs)[number]

export const REACTION_V1 = {
  duration_ms: 180_000,
  feedback_ms: 1_000,
  lapse_ms: 500,
  max_trials: 1_000,
  max_wait_ms: 4_000,
  min_wait_ms: 1_000,
  response_window_ms: 2_000,
} as const

export const reactionMetricBases = [
  'reaction_time_median_ms',
  'reaction_time_lapses',
  'reaction_time_false_starts',
] as const
export type ReactionMetricBase = (typeof reactionMetricBases)[number]

export const reactionMetricName = (base: ReactionMetricBase, input: ReactionInput): string =>
  `${base}_${input}`

export const reactionTrialKinds = ['response', 'false_start', 'miss'] as const
export type ReactionTrialKind = (typeof reactionTrialKinds)[number]

export const reactionTrialSchema = z
  .object({
    at_ms: z.number().min(0).meta({
      description:
        'Milliseconds from the start of the run to the stimulus onset, or to the press for a false start',
    }),
    kind: z.enum(reactionTrialKinds).meta({
      description:
        '`response`: a press within 2 s of the stimulus; `false_start`: a press before it; `miss`: no press within 2 s',
    }),
    reaction_ms: z.number().min(0).nullable().meta({
      description: 'Milliseconds from the stimulus onset to the press; null for a false start or a miss',
    }),
    wait_ms: z.number().min(0).meta({
      description:
        'Milliseconds from the start of the wait to the stimulus onset, or to the press for a false start',
    }),
  })
  .meta({ description: 'One trial of a reaction-time run', id: 'ReactionTrial' })

export type ReactionTrial = z.infer<typeof reactionTrialSchema>

export const testDeviceSchema = z
  .object({
    refresh_hz: z.number().positive().max(1000).nullable().meta({
      description: 'Screen refresh rate measured before the run, in Hz; null when it could not be measured',
    }),
    user_agent: z.string().max(300).meta({ description: "The browser's user agent string" }),
  })
  .meta({ description: 'The device a test was taken on', id: 'TestDevice' })

export type TestDevice = z.infer<typeof testDeviceSchema>

export const testRunDeviceSchema = testDeviceSchema
  .extend({
    browser: z.string().meta({
      description: 'Browser and system read from the user agent, e.g. "Chrome on Android"',
      example: 'Chrome on Android',
    }),
  })
  .meta({ description: 'The device a test was taken on', id: 'TestRunDevice' })

export type TestRunDevice = z.infer<typeof testRunDeviceSchema>

export const addReactionRunBodySchema = z
  .object({
    device: testDeviceSchema,
    finished_at: iso8601DateTimeSchema.meta({ description: 'When the run ended' }),
    id: z.string().uuid().optional().meta({
      description:
        'An ID the client chose for the run, so a retried POST answers the run already stored rather than adding another',
    }),
    input: z.enum(reactionInputs).meta({ description: 'How the user responded: the space bar or touch' }),
    protocol: z.literal('reaction-v1').meta({
      description:
        'reaction-v1: 3 minutes, a stimulus after a random 1–4 s wait, a 2 s response window, a lapse above 500 ms',
    }),
    started_at: iso8601DateTimeSchema.meta({ description: 'When the run started' }),
    trials: z
      .array(reactionTrialSchema)
      .min(1)
      .max(REACTION_V1.max_trials)
      .meta({ description: 'Every trial of the run, in order' }),
  })
  .meta({ description: 'A finished reaction-time run', id: 'AddReactionRunBody' })

export type AddReactionRunBody = z.infer<typeof addReactionRunBodySchema>

export const addTestRunBodySchema = z.discriminatedUnion('protocol', [addReactionRunBodySchema]).meta({
  description: 'A finished run of a built-in test; the server computes its summary from the trials',
  id: 'AddTestRunBody',
})

export type AddTestRunBody = z.infer<typeof addTestRunBodySchema>

export const reactionRunSummarySchema = z
  .object({
    device: testRunDeviceSchema,
    false_starts: z.number().int().meta({ description: 'Presses before the stimulus' }),
    lapses: z
      .number()
      .int()
      .meta({ description: 'Responses slower than 500 ms, plus stimuli with no response within 2 s' }),
    median_ms: z
      .number()
      .nullable()
      .meta({ description: 'Median reaction time of the responses, in ms; null when there were none' }),
    misses: z.number().int().meta({ description: 'Stimuli with no response within 2 s' }),
    responses: z.number().int().meta({ description: 'Responses within 2 s of the stimulus' }),
  })
  .meta({ description: 'The summary the server computed from the trials', id: 'ReactionRunSummary' })

export type ReactionRunSummary = z.infer<typeof reactionRunSummarySchema>

export const testRunMetricSchema = z
  .object({
    metric: z.string().meta({ description: 'Metric name', example: 'reaction_time_median_ms_keyboard' }),
    value: z.number().meta({ description: 'The value written' }),
  })
  .meta({ description: 'A metric point a run writes, at its start', id: 'TestRunMetric' })

export type TestRunMetric = z.infer<typeof testRunMetricSchema>

export const reactionTestRunSchema = z
  .object({
    created_at: iso8601DateTimeSchema,
    deleted_at: iso8601DateTimeSchema.nullable().meta({ description: 'When the run was deleted, if it was' }),
    finished_at: iso8601DateTimeSchema.meta({ description: 'When the run ended' }),
    id: z.string().uuid().meta({ description: 'Test run ID' }),
    input: z.enum(reactionInputs).meta({ description: 'How the user responded' }),
    metrics: z.array(testRunMetricSchema).meta({
      description: 'The metric points this run stands for (source `aurboda_tests`, at `started_at`)',
    }),
    protocol: z.literal('reaction-v1'),
    started_at: iso8601DateTimeSchema.meta({ description: 'When the run started' }),
    summary: reactionRunSummarySchema,
    trials: z
      .array(reactionTrialSchema)
      .optional()
      .meta({ description: 'Every trial of the run; only when asked for' }),
  })
  .meta({ description: 'A reaction-time run', id: 'ReactionTestRun' })

export type ReactionTestRun = z.infer<typeof reactionTestRunSchema>

export const testRunSchema = z.discriminatedUnion('protocol', [reactionTestRunSchema]).meta({
  description: 'A run of a built-in test',
  id: 'TestRun',
})

export type TestRun = z.infer<typeof testRunSchema>

export const testRunsQuerySchema = z
  .object({
    deleted: queryBooleanSchema
      .optional()
      .meta({ description: 'List deleted runs instead, restorable for 30 days (default false)' }),
    from: iso8601DateTimeSchema.optional().meta({ description: 'Runs started at or after this time' }),
    include_trials: queryBooleanSchema
      .optional()
      .meta({ description: "Include every trial's timing (default false)" }),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(500)
      .default(50)
      .meta({ description: 'Most runs to return (default 50, at most 500)' }),
    protocol: z.enum(testProtocols).optional().meta({ description: 'Only runs of this test protocol' }),
    to: iso8601DateTimeSchema.optional().meta({ description: 'Runs started before this time' }),
  })
  .meta({ id: 'TestRunsQuery' })

export type TestRunsQuery = z.infer<typeof testRunsQuerySchema>

export const testRunsResponseSchema = baseResponseSchema
  .extend({ test_runs: z.array(testRunSchema).meta({ description: 'Runs, newest first' }) })
  .meta({ id: 'TestRunsResponse' })

export type TestRunsResponse = z.infer<typeof testRunsResponseSchema>

export const testRunResponseSchema = baseResponseSchema
  .extend({
    metric_errors: z
      .array(z.string())
      .optional()
      .meta({ description: 'Metric points that could not be written, as "<metric>: <error>"' }),
    test_run: testRunSchema.optional(),
  })
  .meta({ id: 'TestRunResponse' })

export type TestRunResponse = z.infer<typeof testRunResponseSchema>
