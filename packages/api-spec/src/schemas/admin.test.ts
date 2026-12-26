import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createInvitationBodySchema, MAX_INVITATION_EXPIRY_HOURS } from './admin.ts'

describe('createInvitationBodySchema', () => {
  it('takes no expiry, or one of up to 30 days', () => {
    assert.equal(MAX_INVITATION_EXPIRY_HOURS, 720)
    for (const body of [{}, { expiry_hours: 1 }, { expiry_hours: 720 }]) {
      assert.deepEqual(createInvitationBodySchema.parse(body), body)
    }
  })

  it('refuses more than 30 days, saying so', () => {
    const result = createInvitationBodySchema.safeParse({ expiry_hours: 721 })
    assert.equal(result.error?.issues[0].message, 'An invitation lasts at most 30 days (720 hours)')
  })

  it('refuses zero, negative and fractional hours', () => {
    for (const expiry_hours of [0, -1, 1.5]) {
      assert.equal(createInvitationBodySchema.safeParse({ expiry_hours }).success, false)
    }
  })
})
