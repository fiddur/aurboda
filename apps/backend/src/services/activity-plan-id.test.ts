import { describe, expect, test } from 'vitest'

import { activityPlanIdError, type PlanExists } from './activity-plan-id.ts'

const known = '11111111-1111-4111-8111-111111111111'
const unknown = '22222222-2222-4222-8222-222222222222'
const exists: PlanExists = async (_user, id) => id === known
const never: PlanExists = async () => false

describe('activityPlanIdError', () => {
  test('passes a write without data', async () => {
    expect(await activityPlanIdError('u', undefined, undefined, never)).toBeNull()
  })

  test('passes data without a plan_id', async () => {
    expect(await activityPlanIdError('u', known, { sets: [] }, never)).toBeNull()
  })

  test('passes clearing the plan_id', async () => {
    expect(await activityPlanIdError('u', known, { plan_id: null }, never)).toBeNull()
  })

  test('passes an unchanged plan_id even when its plan is gone', async () => {
    expect(await activityPlanIdError('u', unknown, { plan_id: unknown }, never)).toBeNull()
  })

  test('refuses a plan_id that is not a UUID without looking it up', async () => {
    let looked = false
    const spy: PlanExists = async () => {
      looked = true
      return true
    }
    expect(await activityPlanIdError('u', undefined, { plan_id: 'plan-1' }, spy)).toBe(
      'Unknown strength plan: "plan-1"',
    )
    expect(looked).toBe(false)
  })

  test('refuses a plan_id that is not a string', async () => {
    expect(await activityPlanIdError('u', undefined, { plan_id: 5 }, exists)).toBe('Unknown strength plan: 5')
  })

  test('refuses an unknown plan', async () => {
    expect(await activityPlanIdError('u', known, { plan_id: unknown }, exists)).toBe(
      `Unknown strength plan: "${unknown}"`,
    )
  })

  test('passes a plan of the user', async () => {
    expect(await activityPlanIdError('u', undefined, { plan_id: known }, exists)).toBeNull()
  })
})
