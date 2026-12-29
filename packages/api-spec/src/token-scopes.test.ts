import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  isLoneTokenScope,
  isSourceTokenScope,
  isTokenScope,
  tokenScopeInfo,
  tokenScopes,
  tokenScopesAllow,
  tokenScopesOpenMcp,
  tokenScopesWiden,
  type TokenNeed,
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

describe('isLoneTokenScope', () => {
  it('is the whole account and each source', () => {
    assert.deepEqual(tokenScopes.filter(isLoneTokenScope), [
      'source:owntracks',
      'source:scrobbles',
      'source:activitywatch',
      'account',
    ])
  })
})

describe('tokenScopesOpenMcp', () => {
  it('lets in full access and every scope but a source', () => {
    assert.equal(tokenScopesOpenMcp(null), true)
    for (const scope of tokenScopes) {
      assert.equal(tokenScopesOpenMcp([scope]), !scope.startsWith('source:'), scope)
    }
    assert.equal(tokenScopesOpenMcp(['write:dreams', 'read']), true)
  })

  it('refuses no scopes, and those this version does not know', () => {
    for (const scopes of [[], ['write:dreams'], ['full'], ['unlisted'], ['source:dreams', 'constructor']]) {
      assert.equal(tokenScopesOpenMcp(scopes), false, `${scopes}`)
    }
  })
})

describe('tokenScopesWiden', () => {
  it('says whether the new scopes open anything the old did not', () => {
    const cases: [string[] | null, string[] | null, boolean][] = [
      [null, null, false],
      [null, ['account'], false],
      [['account'], null, true],
      [['account'], ['read', 'write:food'], false],
      [['read'], ['read', 'write:food'], true],
      [['read', 'write:food'], ['write:food'], false],
      [['read'], ['write:food'], true],
      [['write:sources'], ['source:activitywatch'], false],
      [['read'], ['read', 'write:dreams'], false],
      [['write:dreams'], ['read'], true],
    ]
    for (const [from, to, widens] of cases) {
      assert.equal(tokenScopesWiden(from, to), widens, `${from} to ${to}`)
    }
  })
})

describe('tokenScopesAllow', () => {
  const needs: readonly TokenNeed[] = [...tokenScopes, 'unlisted']

  it('a token without scopes may do everything', () => {
    for (const need of needs) assert.equal(tokenScopesAllow(null, need), true)
  })

  it('a scope opens what it names and nothing else, except that all sources include the ActivityWatch agent', () => {
    for (const held of tokenScopes.filter((scope) => scope !== 'account')) {
      for (const need of needs) {
        const wider = held === 'write:sources' && need === 'source:activitywatch'
        assert.equal(tokenScopesAllow([held], need), held === need || wider, `${held} for ${need}`)
      }
    }
  })

  it('account opens everything but the administration of the server', () => {
    assert.deepEqual(
      needs.filter((need) => !tokenScopesAllow(['account'], need)),
      ['admin', 'unlisted'],
    )
  })

  it('no scopes, unknown ones and the words that are no scope open nothing', () => {
    for (const scopes of [
      [],
      ['source'],
      ['write'],
      ['full'],
      ['unlisted'],
      ['read:body'],
      ['constructor'],
    ]) {
      for (const need of needs) assert.equal(tokenScopesAllow(scopes, need), false, `${scopes} for ${need}`)
    }
  })

  it('a scope this version knows still works beside one it does not', () => {
    assert.equal(tokenScopesAllow(['write:dreams', 'read'], 'read'), true)
    assert.equal(tokenScopesAllow(['write:dreams', 'read'], 'write:journal'), false)
  })
})
