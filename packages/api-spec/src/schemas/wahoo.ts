import { z } from 'zod'

import { baseResponseSchema } from './common.ts'
import { providerSyncStatusSchema, wahooHistoryStatusSchema } from './sync.ts'

export const wahooSyncStartSchema = z.enum(['syncing', 'not_connected', 'already_syncing']).meta({
  description:
    'syncing: a pass over the Wahoo workouts started in the background; not_connected: no Wahoo account is connected; already_syncing: a pass is running already',
  id: 'WahooSyncStart',
})

export type WahooSyncStart = z.infer<typeof wahooSyncStartSchema>

export const wahooSyncResponseSchema = baseResponseSchema
  .extend({ status: wahooSyncStartSchema.optional() })
  .meta({ id: 'WahooSyncResponse' })

export type WahooSyncResponse = z.infer<typeof wahooSyncResponseSchema>

export const wahooSyncStatusResponseSchema = baseResponseSchema
  .extend({
    states: z.array(providerSyncStatusSchema).optional().meta({ description: 'Wahoo sync states' }),
    ...wahooHistoryStatusSchema.partial().shape,
  })
  .meta({ id: 'WahooSyncStatusResponse' })

export type WahooSyncStatusResponse = z.infer<typeof wahooSyncStatusResponseSchema>
