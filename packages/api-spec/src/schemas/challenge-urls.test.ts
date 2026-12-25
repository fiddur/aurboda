import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { quantChallengeJoinBodySchema, quantChallengeLeaveBodySchema } from './challenges-quantpub.ts'
import {
  challengePreviewQuerySchema,
  joinChallengeBodySchema,
  registerChallengeMemberBodySchema,
} from './challenges.ts'

const URL_OK = 'https://peer.example/u/bob'

const register = {
  data_endpoint_url: 'https://peer.example/api/challenge-data/bob/tok',
  display_name: 'bob',
  identity_base_url: URL_OK,
  join_token: 'jt',
}
const join = {
  actor: URL_OK,
  currentEntryUrl: URL_OK,
  entryUrl: URL_OK,
  joinToken: 'jt',
  name: 'bob',
  url: URL_OK,
}

const cases = [
  [
    'RegisterChallengeMemberBody.data_endpoint_url',
    registerChallengeMemberBodySchema,
    register,
    'data_endpoint_url',
  ],
  [
    'RegisterChallengeMemberBody.identity_base_url',
    registerChallengeMemberBodySchema,
    register,
    'identity_base_url',
  ],
  ['QuantChallengeJoinBody.actor', quantChallengeJoinBodySchema, join, 'actor'],
  ['QuantChallengeJoinBody.currentEntryUrl', quantChallengeJoinBodySchema, join, 'currentEntryUrl'],
  ['QuantChallengeJoinBody.entryUrl', quantChallengeJoinBodySchema, join, 'entryUrl'],
  ['QuantChallengeJoinBody.url', quantChallengeJoinBodySchema, join, 'url'],
  ['QuantChallengeLeaveBody.entryUrl', quantChallengeLeaveBodySchema, {}, 'entryUrl'],
  ['JoinChallengeBody.challenge_url', joinChallengeBodySchema, {}, 'challenge_url'],
  ['ChallengePreviewQuery.challenge_url', challengePreviewQuerySchema, {}, 'challenge_url'],
] as const

describe('challenge request URLs', () => {
  for (const [name, schema, body, field] of cases) {
    it(`${name} takes http and https only`, () => {
      const accepts = (url: string) => schema.safeParse({ ...body, [field]: url }).success
      assert.equal(accepts('https://peer.example/u/bob/abc'), true)
      assert.equal(accepts('http://localhost:8080/u/bob/abc'), true)
      for (const url of [
        'javascript:alert(1)',
        'data:text/html,x',
        'ftp://peer.example/u/bob',
        'not a url',
      ]) {
        assert.equal(accepts(url), false, url)
      }
    })
  }

  it('keeps an absent or null actor valid', () => {
    const { actor: _actor, currentEntryUrl: _entry, ...required } = join
    assert.equal(quantChallengeJoinBodySchema.safeParse(required).success, true)
    assert.equal(quantChallengeJoinBodySchema.safeParse({ ...join, actor: null }).success, true)
  })
})
