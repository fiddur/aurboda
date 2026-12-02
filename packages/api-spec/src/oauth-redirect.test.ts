import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isSafeRedirectUri } from './oauth-redirect.ts'

describe('isSafeRedirectUri', () => {
  it('accepts web callbacks, loopback ports and an app scheme', () => {
    assert.equal(isSafeRedirectUri('https://claude.ai/api/mcp/auth_callback'), true)
    assert.equal(isSafeRedirectUri('http://127.0.0.1:6274/oauth/callback'), true)
    assert.equal(isSafeRedirectUri('cursor://anysphere.cursor-mcp/oauth/callback'), true)
  })

  it('refuses a scheme the browser would run or resolve locally', () => {
    assert.equal(isSafeRedirectUri('javascript:alert(1)'), false)
    assert.equal(isSafeRedirectUri('javascript://client.test/%0aalert(1)'), false)
    assert.equal(isSafeRedirectUri('JavaScript://client.test/%0aalert(1)'), false)
    assert.equal(isSafeRedirectUri('data:text/html,<script>alert(1)</script>'), false)
    assert.equal(isSafeRedirectUri('file:///etc/passwd'), false)
  })

  it('refuses what is not a URL', () => {
    assert.equal(isSafeRedirectUri('not a url'), false)
    assert.equal(isSafeRedirectUri(''), false)
  })
})
