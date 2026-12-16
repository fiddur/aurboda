import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { dashboardWidgetSchema } from './dashboard.ts'

const challengeCard = (config: Record<string, unknown>) => ({ config, id: 'w1', type: 'challenge_card' })

describe('challenge_card widget', () => {
  it('accepts an https challenge URL', () => {
    const parsed = dashboardWidgetSchema.parse(
      challengeCard({ challenge_url: 'https://aurboda.net/u/anna/run-may' }),
    )
    assert.deepEqual(parsed, {
      config: { challenge_url: 'https://aurboda.net/u/anna/run-may' },
      id: 'w1',
      type: 'challenge_card',
    })
  })

  it('accepts an optional title', () => {
    const parsed = dashboardWidgetSchema.parse(
      challengeCard({ challenge_url: 'https://example.org/u/bo/steps', title: 'Office steps' }),
    )
    assert.equal(parsed.type === 'challenge_card' && parsed.config.title, 'Office steps')
  })

  it('rejects a missing challenge_url', () => {
    assert.equal(dashboardWidgetSchema.safeParse(challengeCard({})).success, false)
  })

  it('rejects a challenge_url that is not a URL', () => {
    assert.equal(dashboardWidgetSchema.safeParse(challengeCard({ challenge_url: 'run-may' })).success, false)
  })
})
