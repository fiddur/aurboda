import { z } from 'zod'

import { baseResponseSchema, createDataResponseSchema, iso8601DateTimeSchema } from './common.ts'
import { measurementSchema } from './metric-list.ts'

export const MEASUREMENTS_DEFAULT_LIMIT = 50
export const MEASUREMENTS_MAX_LIMIT = 200

export const measurementsQuerySchema = z
  .object({
    cursor: z.string().min(1).max(200).optional().meta({
      description: 'The `next_cursor` of the previous page; leave out for the first page',
    }),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(MEASUREMENTS_MAX_LIMIT)
      .optional()
      .meta({ description: `Measurements per page (default ${MEASUREMENTS_DEFAULT_LIMIT})` }),
    source: z.string().min(1).max(50).optional().meta({ description: 'Only measurements from this source' }),
    until: iso8601DateTimeSchema.optional().meta({
      description: 'Only measurements at or before this time; leave out to start at the latest one',
    }),
  })
  .meta({ description: "A page of a metric's measurements", id: 'MeasurementsQuery' })

export type MeasurementsQuery = z.infer<typeof measurementsQuerySchema>

export const measurementsPageSchema = z
  .object({
    measurements: z.array(measurementSchema).meta({ description: 'The measurements, newest first' }),
    metric: z.string().meta({ description: 'Metric name' }),
    next_cursor: z
      .string()
      .nullable()
      .meta({ description: 'Pass as `cursor` for the next, older page; null on the last page' }),
    sources: z.array(z.string()).meta({
      description: 'Every source the metric has measurements from, whatever the query asks for',
    }),
    unit: z.string().meta({ description: 'The unit the values are in' }),
  })
  .meta({ description: "A page of a metric's measurements, newest first", id: 'MeasurementsPage' })

export type MeasurementsPage = z.infer<typeof measurementsPageSchema>

export const measurementsResponseSchema = createDataResponseSchema(measurementsPageSchema).meta({
  id: 'MeasurementsResponse',
})

export type MeasurementsResponse = z.infer<typeof measurementsResponseSchema>

export const updateMeasurementBodySchema = z
  .object({
    new_time: iso8601DateTimeSchema.optional().meta({ description: 'New time of the measurement' }),
    new_value: z.number().optional().meta({ description: "New value, in the metric's unit", example: 72.4 }),
  })
  .refine((body) => body.new_time !== undefined || body.new_value !== undefined, {
    message: 'Give new_time, new_value or both',
    path: ['new_value'],
  })
  .meta({ description: 'What to change of one measurement; at least one field', id: 'UpdateMeasurementBody' })

export type UpdateMeasurementBody = z.infer<typeof updateMeasurementBodySchema>

export const updateMeasurementResponseSchema = baseResponseSchema
  .extend({
    id: z.string().optional().meta({
      description: 'Composite entity ID the measurement now has (format: time|metric|source)',
    }),
    metric: z.string().optional().meta({ description: 'Metric name' }),
    source: z.string().optional().meta({
      description: "Data source the measurement now has: `aurboda`, the user's own values",
    }),
    time: iso8601DateTimeSchema.optional().meta({ description: 'Measurement time' }),
    unit: z.string().optional().meta({ description: 'The unit the value is stored in' }),
    value: z.number().optional().meta({ description: 'The value as stored' }),
  })
  .meta({ id: 'UpdateMeasurementResponse' })

export type UpdateMeasurementResponse = z.infer<typeof updateMeasurementResponseSchema>
