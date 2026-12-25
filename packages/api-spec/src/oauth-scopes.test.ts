import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  hasOAuthScope,
  isOAuthScope,
  oauthScopeLabels,
  oauthScopes,
  parseOAuthScopes,
  unknownOAuthScopes,
} from './oauth-scopes.ts'

describe('parseOAuthScopes', () => {
  it('splits on any whitespace, keeping the order and dropping repeats', () => {
    assert.deepEqual(parseOAuthScopes('  write:statuses\tprofile \n write:statuses '), [
      'write:statuses',
      'profile',
    ])
  })

  it('is empty for a blank text', () => {
    assert.deepEqual(parseOAuthScopes(''), [])
    assert.deepEqual(parseOAuthScopes('  \n'), [])
  })

  it('keeps unknown names, which unknownOAuthScopes reports', () => {
    assert.deepEqual(parseOAuthScopes('profile read'), ['profile', 'read'])
    assert.deepEqual(unknownOAuthScopes('profile read write read'), ['read', 'write'])
    assert.deepEqual(unknownOAuthScopes(oauthScopes.join(' ')), [])
  })
})

describe('hasOAuthScope', () => {
  it('holds only for a scope that was granted by its exact name', () => {
    assert.equal(hasOAuthScope(['profile', 'write:statuses'], 'write:statuses'), true)
    assert.equal(hasOAuthScope(['profile', 'write'], 'write:statuses'), false)
    assert.equal(hasOAuthScope([], 'profile'), false)
  })
})

describe('isOAuthScope', () => {
  it('takes no name an object inherits', () => {
    assert.equal(isOAuthScope('profile'), true)
    assert.equal(isOAuthScope('constructor'), false)
  })
})

describe('oauthScopeLabels', () => {
  it('has a label for every scope', () => {
    assert.deepEqual(Object.keys(oauthScopeLabels).sort(), [...oauthScopes].sort())
  })
})
