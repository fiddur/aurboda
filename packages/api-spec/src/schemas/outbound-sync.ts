/**
 * Used by the Android app to fetch pending changes from the backend
 * and write them to Health Connect.
 */

import { z } from 'zod'

import { baseResponseSchema, iso8601DateTimeSchema } from './common.ts'

export const outboundSyncOperationSchema = z.enum(['insert', 'update', 'delete']).meta({
  description: 'Type of operation to perform in Health Connect',
  id: 'OutboundSyncOperation',
})

export type OutboundSyncOperation = z.infer<typeof outboundSyncOperationSchema>

export const outboundSyncStatusSchema = z.enum(['pending', 'synced', 'failed']).meta({
  description: 'Status of the outbound sync entry',
  id: 'OutboundSyncStatus',
})

export type OutboundSyncStatus = z.infer<typeof outboundSyncStatusSchema>

export const outboundSyncEntrySchema = z
  .object({
    created_at: iso8601DateTimeSchema.meta({ description: 'When the change was queued' }),
    entity_id: z.string().meta({ description: 'ID of the entity that changed' }),
    entity_type: z.string().meta({ description: 'Type of entity (activity, time_series)' }),
    fail_count: z.number().int().meta({ description: 'Number of times sync has failed for this entry' }),
    fail_reason: z.string().optional().meta({ description: 'Reason for the most recent sync failure' }),
    hc_record_id: z.string().optional().meta({ description: 'Health Connect record ID (set after sync)' }),
    hc_record_type: z
      .string()
      .meta({ description: 'Health Connect record type to write (e.g., ExerciseSessionRecord)' }),
    id: z.string().uuid().meta({ description: 'Sync queue entry ID' }),
    operation: outboundSyncOperationSchema,
    payload: z.record(z.string(), z.unknown()).meta({
      description: 'Data to write to Health Connect',
    }),
    status: outboundSyncStatusSchema,
    synced_at: iso8601DateTimeSchema.optional().meta({ description: 'When the sync was completed' }),
  })
  .meta({ description: 'A pending change to push to Health Connect', id: 'OutboundSyncEntry' })

export type OutboundSyncEntry = z.infer<typeof outboundSyncEntrySchema>

export const outboundSyncResponseSchema = baseResponseSchema
  .extend({
    data: z.array(outboundSyncEntrySchema).optional().meta({
      description: 'Pending outbound sync entries',
    }),
    total_pending: z.number().int().optional().meta({
      description: 'Total number of pending entries in the queue (for pagination)',
    }),
  })
  .meta({ id: 'OutboundSyncResponse' })

export type OutboundSyncResponse = z.infer<typeof outboundSyncResponseSchema>

export const OUTBOUND_SYNC_HISTORY_MAX_LIMIT = 500

export const outboundSyncHistoryQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(OUTBOUND_SYNC_HISTORY_MAX_LIMIT)
      .optional()
      .meta({
        description: `Max entries to return, at most ${OUTBOUND_SYNC_HISTORY_MAX_LIMIT} (default 50)`,
      }),
  })
  .meta({ id: 'OutboundSyncHistoryQuery' })

export type OutboundSyncHistoryQuery = z.infer<typeof outboundSyncHistoryQuerySchema>

export const outboundSyncViews = ['pending', 'history'] as const

export const outboundSyncToolSchema = z
  .object({
    limit: outboundSyncHistoryQuerySchema.shape.limit.meta({
      description: `Max entries to return, at most ${OUTBOUND_SYNC_HISTORY_MAX_LIMIT} (default 100 for pending, 50 for history)`,
    }),
    view: z.enum(outboundSyncViews).optional().meta({
      description:
        'pending (default): what is still to be written, with total_pending; history: every entry, synced and failed ones too',
    }),
  })
  .meta({ description: 'Input for reading the outbound sync queue over MCP', id: 'OutboundSyncToolInput' })

export const outboundSyncAckItemSchema = z
  .object({
    hc_record_id: z
      .string()
      .optional()
      .meta({ description: 'Health Connect record ID assigned after writing' }),
    id: z.string().uuid().meta({ description: 'Sync queue entry ID to acknowledge' }),
  })
  .meta({ id: 'OutboundSyncAckItem' })

export type OutboundSyncAckItem = z.infer<typeof outboundSyncAckItemSchema>

export const outboundSyncAckBodySchema = z
  .object({
    entries: z.array(outboundSyncAckItemSchema).min(1).meta({
      description: 'List of sync entries to acknowledge',
    }),
  })
  .meta({ id: 'OutboundSyncAckBody' })

export type OutboundSyncAckBody = z.infer<typeof outboundSyncAckBodySchema>

export const outboundSyncActions = ['ack', 'requeue'] as const

export const updateOutboundSyncToolSchema = z
  .object({
    action: z.enum(outboundSyncActions).meta({
      description:
        'ack: the entries were written to Health Connect; requeue: try a failed or synced entry again',
    }),
    entries: outboundSyncAckBodySchema.shape.entries
      .optional()
      .meta({ description: 'For ack: the entries to acknowledge' }),
    id: z.string().uuid().optional().meta({ description: 'For requeue: the ID of the queue entry' }),
  })
  .meta({
    description: 'Input for updating the outbound sync queue over MCP',
    id: 'UpdateOutboundSyncToolInput',
  })

export const outboundSyncAckResponseSchema = baseResponseSchema
  .extend({
    acknowledged: z.number().int().optional().meta({
      description: 'Number of entries acknowledged',
    }),
  })
  .meta({ id: 'OutboundSyncAckResponse' })

export type OutboundSyncAckResponse = z.infer<typeof outboundSyncAckResponseSchema>

export const outboundSyncFailItemSchema = z
  .object({
    id: z.string().uuid().meta({ description: 'Sync queue entry ID that failed' }),
    reason: z.string().meta({ description: 'Reason for the failure' }),
  })
  .meta({ id: 'OutboundSyncFailItem' })

export type OutboundSyncFailItem = z.infer<typeof outboundSyncFailItemSchema>

export const outboundSyncFailBodySchema = z
  .object({
    entries: z.array(outboundSyncFailItemSchema).min(1).meta({
      description: 'List of sync entries that failed',
    }),
  })
  .meta({ description: 'Report outbound sync failures from Health Connect', id: 'OutboundSyncFailBody' })

export type OutboundSyncFailBody = z.infer<typeof outboundSyncFailBodySchema>

export const outboundSyncFailResponseSchema = baseResponseSchema
  .extend({
    reported: z.number().int().optional().meta({
      description: 'Number of failures reported',
    }),
  })
  .meta({ id: 'OutboundSyncFailResponse' })

export type OutboundSyncFailResponse = z.infer<typeof outboundSyncFailResponseSchema>

export const outboundSyncRequeueBodySchema = z
  .object({
    id: z.string().uuid().meta({ description: 'Sync queue entry ID to re-queue' }),
  })
  .meta({
    description: 'Re-queue a failed or synced outbound sync entry for retry',
    id: 'OutboundSyncRequeueBody',
  })

export type OutboundSyncRequeueBody = z.infer<typeof outboundSyncRequeueBodySchema>

export const outboundSyncRequeueResponseSchema = baseResponseSchema
  .extend({
    requeued: z.boolean().optional().meta({
      description: 'Whether the entry was successfully re-queued',
    }),
  })
  .meta({ id: 'OutboundSyncRequeueResponse' })

export type OutboundSyncRequeueResponse = z.infer<typeof outboundSyncRequeueResponseSchema>
