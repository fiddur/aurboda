import { describe, expect, test } from 'vitest'

import { refreshComputedMetrics } from './computed-metrics-refresh.ts'

describe('refreshComputedMetrics', () => {
  test('runs every refresher; one that throws is audited and the others still run', async () => {
    const ran: string[] = []
    const audited: unknown[][] = []
    const refresh = refreshComputedMetrics(
      {
        'First metrics': async (user) => {
          ran.push(`first:${user}`)
          throw new Error('boom')
        },
        'Second metrics': async (user) => {
          ran.push(`second:${user}`)
        },
      },
      (...args) => audited.push(args),
    )

    await refresh('alice')

    expect(ran).toEqual(['first:alice', 'second:alice'])
    expect(audited).toEqual([['alice', 'data', 'First metrics refresh failed', { error: 'Error: boom' }]])
  })
})
