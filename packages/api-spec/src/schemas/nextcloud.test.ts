import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { setNextcloudCalendarsBodySchema, startNextcloudLoginBodySchema } from './nextcloud.ts'

describe('startNextcloudLoginBodySchema', () => {
  const parse = (server_url: unknown) => startNextcloudLoginBodySchema.safeParse({ server_url })

  it('trims the address', () => {
    assert.deepEqual(parse('  cloud.example.org ').data, { server_url: 'cloud.example.org' })
  })

  it('refuses an empty or overlong one', () => {
    assert.equal(parse('   ').success, false)
    assert.equal(parse('a'.repeat(2001)).success, false)
    assert.equal(parse(undefined).success, false)
  })
})

describe('setNextcloudCalendarsBodySchema', () => {
  const parse = (hrefs: unknown) => setNextcloudCalendarsBodySchema.safeParse({ hrefs }).success

  it('takes a selection, also an empty one', () => {
    assert.equal(parse(['/remote.php/dav/calendars/alice/personal/']), true)
    assert.equal(parse([]), true)
  })

  it('refuses too many, an empty or overlong href, and none given', () => {
    assert.equal(parse(Array.from({ length: 201 }, (_, i) => `/${i}`)), false)
    assert.equal(parse(['']), false)
    assert.equal(parse(['a'.repeat(2001)]), false)
    assert.equal(parse(undefined), false)
  })
})
