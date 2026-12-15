import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  clearTrainingInstructions,
  getTrainingInstructions,
  setTrainingInstructions,
} from './training-instructions.ts'

const CONTAINER_TIMEOUT = 120_000

describe('Training instructions integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('is null when none are written', async () => {
    expect(await getTrainingInstructions(getTestUser())).toBeNull()
  })

  test('stores the text and reads it back', async () => {
    const user = getTestUser()
    const stored = await setTrainingInstructions(user, 'Push/pull/legs.\nNo overhead pressing.')

    expect(stored.text).toBe('Push/pull/legs.\nNo overhead pressing.')
    expect(stored.updated_at).toBeInstanceOf(Date)
    expect(await getTrainingInstructions(user)).toEqual(stored)
  })

  test('a second write replaces the text and moves updated_at', async () => {
    const user = getTestUser()
    const first = await setTrainingInstructions(user, 'First')
    await new Promise((resolve) => setTimeout(resolve, 10))
    const second = await setTrainingInstructions(user, 'Second')

    expect(second.text).toBe('Second')
    expect(second.updated_at.getTime()).toBeGreaterThan(first.updated_at.getTime())
    expect(await getTrainingInstructions(user)).toEqual(second)
  })

  test('clearing removes the text', async () => {
    const user = getTestUser()
    await setTrainingInstructions(user, 'Something')
    await clearTrainingInstructions(user)

    expect(await getTrainingInstructions(user)).toBeNull()
  })
})
