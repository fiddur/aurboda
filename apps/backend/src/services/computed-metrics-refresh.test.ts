import { describe, expect, test } from 'vitest'

import { refreshComputedMetrics } from './computed-metrics-refresh.ts'

describe('refreshComputedMetrics', () => {
  test('runs the refreshers in the order given; one that throws is audited and the others still run', async () => {
    const ran: string[] = []
    const audited: unknown[][] = []
    const refresh = refreshComputedMetrics(
      [
        {
          label: 'Zeta metrics',
          refresh: async (user) => {
            ran.push(`zeta:${user}`)
          },
        },
        {
          label: 'Beta metrics',
          refresh: async (user) => {
            ran.push(`beta:${user}`)
            throw new Error('boom')
          },
        },
        {
          label: 'Alpha metrics',
          refresh: async (user) => {
            ran.push(`alpha:${user}`)
          },
        },
      ],
      (...args) => audited.push(args),
    )

    await refresh('alice')

    expect(ran).toEqual(['zeta:alice', 'beta:alice', 'alpha:alice'])
    expect(audited).toEqual([['alice', 'data', 'Beta metrics refresh failed', { error: 'Error: boom' }]])
  })
})
