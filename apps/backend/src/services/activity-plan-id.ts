import { UNKNOWN_STRENGTH_PLAN_ERROR } from '@aurboda/api-spec'

import { getStrengthPlan } from '../db/index.ts'
import { UUID_RE } from '../utils.ts'

export type PlanExists = (user: string, id: string) => Promise<boolean>

export const planExists: PlanExists = async (user, id) => (await getStrengthPlan(user, id)) !== null

/**
 * Why `data.plan_id` cannot be written, or null. Only a set or changed id is checked, so a session of a deleted plan
 * stays editable.
 */
export const activityPlanIdError = async (
  user: string,
  previous: unknown,
  data: Record<string, unknown> | undefined,
  exists: PlanExists = planExists,
): Promise<string | null> => {
  if (data === undefined || !Object.hasOwn(data, 'plan_id')) return null
  const value = data.plan_id
  if (value === null || value === previous) return null
  // strength_plans.id is a UUID column: anything else would make the lookup throw.
  if (typeof value === 'string' && UUID_RE.test(value) && (await exists(user, value))) return null
  return `${UNKNOWN_STRENGTH_PLAN_ERROR}: ${JSON.stringify(value)}`
}
