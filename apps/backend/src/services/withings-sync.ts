import type { WithingsSyncResult } from '@aurboda/api-spec'

import type { WithingsClient } from '../integrations/withings/client.ts'
import type { WithingsSyncOptions } from '../integrations/withings/sync.ts'
import type { ActivityNotifier } from './deduction-queue.ts'

import { syncWithingsMeasurements } from '../integrations/withings/sync.ts'

export interface WithingsSyncServiceDeps {
  syncMeasurements: typeof syncWithingsMeasurements
}

const defaultDeps: WithingsSyncServiceDeps = {
  syncMeasurements: (...args) => syncWithingsMeasurements(...args),
}

/**
 * The one Withings sync for REST, MCP, notifications and the scheduler: null when the user has not connected
 * Withings. When it wrote anything, deduction rules run over the measurement times it wrote.
 */
export const syncWithingsForUser = async (
  user: string,
  withings: WithingsClient,
  options: WithingsSyncOptions,
  notifier?: ActivityNotifier,
  deps: WithingsSyncServiceDeps = defaultDeps,
): Promise<WithingsSyncResult | null> => {
  if (!(await withings.isConnected(user))) return null
  const { written, ...result } = await deps.syncMeasurements(user, withings, options)
  if (notifier && written) notifier(user, '*', written.from, written.to)
  return result
}
