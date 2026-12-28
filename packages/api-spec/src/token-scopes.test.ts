import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { openApiDocument } from './openapi-document.ts'
import {
  isSourceTokenScope,
  isTokenScope,
  requiredTokenScope,
  sourceTokenScopes,
  tokenScopeInfo,
  tokenScopes,
  tokenScopesAllow,
} from './token-scopes.ts'

describe('tokenScopeInfo', () => {
  it('every scope has a name and a label', () => {
    assert.deepEqual(Object.keys(tokenScopeInfo).sort(), [...tokenScopes].sort())
    for (const { label, name } of Object.values(tokenScopeInfo)) {
      assert.ok(name.length > 0)
      assert.ok(label.length > 0)
    }
  })
})

describe('isTokenScope and isSourceTokenScope', () => {
  it('take the exact names only, and none an object inherits', () => {
    for (const is of [isTokenScope, isSourceTokenScope]) {
      assert.equal(is('source:owntracks'), true)
      assert.equal(is('owntracks'), false)
      assert.equal(is('full'), false)
      assert.equal(is('constructor'), false)
    }
  })
})

describe('tokenScopesAllow', () => {
  it('only a token without scopes has full access', () => {
    assert.equal(tokenScopesAllow(null, 'full'), true)
    for (const scope of tokenScopes) assert.equal(tokenScopesAllow(null, scope), true)
    for (const scopes of [[], ['read'], ['full'], ['source:owntracks'], [...tokenScopes]]) {
      assert.equal(tokenScopesAllow(scopes, 'full'), false)
    }
  })

  it('a source scope allows its own need only', () => {
    for (const held of sourceTokenScopes) {
      for (const need of sourceTokenScopes) assert.equal(tokenScopesAllow([held], need), held === need)
    }
    for (const need of sourceTokenScopes) {
      assert.equal(tokenScopesAllow([], need), false)
      assert.equal(tokenScopesAllow(['source'], need), false)
    }
  })
})

describe('requiredTokenScope', () => {
  it('requires full access for every bearer operation in the document except POST /sync/activitywatch', () => {
    const scoped: string[] = []
    let bearerOperations = 0
    for (const [path, item] of Object.entries(openApiDocument.paths ?? {})) {
      for (const [method, operation] of Object.entries(item as Record<string, unknown>)) {
        const security = (operation as { security?: Record<string, unknown>[] } | undefined)?.security
        if (!security?.some((scheme) => 'bearerAuth' in scheme)) continue
        bearerOperations += 1
        const need = requiredTokenScope(method, path)
        if (need !== 'full') scoped.push(`${method.toUpperCase()} ${path} ${need}`)
      }
    }
    assert.ok(bearerOperations > 100)
    assert.deepEqual(scoped, ['POST /sync/activitywatch source:activitywatch'])
  })

  it('reads a trailing slash as the same operation', () => {
    assert.equal(requiredTokenScope('POST', '/sync/activitywatch/'), 'source:activitywatch')
    assert.equal(requiredTokenScope('post', '/sync/activitywatch'), 'source:activitywatch')
  })

  it('refuses other spellings', () => {
    for (const [method, path] of [
      ['GET', '/sync/activitywatch'],
      ['PUT', '/sync/activitywatch'],
      ['POST', '/sync/activitywatch//'],
      ['POST', '//sync/activitywatch'],
      ['POST', '/sync//activitywatch'],
      ['POST', '/Sync/ActivityWatch'],
      ['POST', '/sync/%61ctivitywatch'],
      ['POST', '/sync/activitywatch/status'],
      ['POST', '/api/sync/activitywatch'],
      ['POST', '/'],
      ['POST', ''],
    ]) {
      assert.equal(requiredTokenScope(method, path), 'full', `${method} ${path}`)
    }
  })
})
