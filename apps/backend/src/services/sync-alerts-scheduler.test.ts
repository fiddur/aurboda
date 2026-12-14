import { describe, expect, test } from 'vitest'

import { runSyncAlerts } from './sync-alerts-scheduler.ts'

describe('runSyncAlerts', () => {
  test('visits every user', async () => {
    const visited: string[] = []
    const count = await runSyncAlerts({
      listUsers: async () => ['alice', 'bob'],
      raiseSyncAlerts: async (user) => visited.push(user),
    })
    expect(count).toBe(2)
    expect(visited).toEqual(['alice', 'bob'])
  })

  test('one failing user does not stop the rest, and is reported', async () => {
    const visited: string[] = []
    const errors: [string, unknown][] = []
    const boom = new Error('db gone')
    await runSyncAlerts({
      listUsers: async () => ['alice', 'bob', 'carol'],
      onUserError: (user, error) => errors.push([user, error]),
      raiseSyncAlerts: async (user) => {
        if (user === 'bob') throw boom
        visited.push(user)
      },
    })
    expect(visited).toEqual(['alice', 'carol'])
    expect(errors).toEqual([['bob', boom]])
  })
})
