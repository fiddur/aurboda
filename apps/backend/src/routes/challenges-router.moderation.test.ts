import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type * as ThreadModule from '../services/challenge-thread.ts'

vi.mock('../services/challenge-thread.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ThreadModule>()),
  readChallengeThread: vi.fn(async () => ({ error: 'stub', ok: false, status: 404 })),
  setChallengeThreadEntryHidden: vi.fn(async () => ({ error: 'stub', ok: false, status: 404 })),
}))

const { readChallengeThread, setChallengeThreadEntryHidden } = await import('../services/challenge-thread.ts')
const { createChallengesRouter } = await import('./challenges-router.ts')

const URL_ = 'https://aurboda.test/u/bob/abc'

const send = async (user: string, scopes: readonly string[] | null | undefined) => {
  const app = express()
  app.use(express.json())
  app.use(
    '/challenges',
    createChallengesRouter(
      (req, _res, next) => {
        req.user = user
        req.token_scopes = scopes
        next()
      },
      'https://aurboda.test',
      'https://aurboda.test/api',
      async () => ({ challenges: [], errors: [] }) as never,
      { isAdmin: async (name) => name === 'root' },
    ),
  )
  const http = supertest(app)
  await http.get('/challenges/thread').query({ challenge_url: URL_ }).expect(404)
  await http.post('/challenges/thread/entries/e1/hidden').send({ challenge_url: URL_ }).expect(404)
  await http.delete('/challenges/thread/entries/e1/hidden').query({ challenge_url: URL_ }).expect(404)
  return [
    vi.mocked(readChallengeThread).mock.calls[0]?.[4],
    ...vi.mocked(setChallengeThreadEntryHidden).mock.calls.map((args) => args[2]),
  ]
}

describe("an admin's say over the comments of any challenge", () => {
  beforeEach(() => vi.clearAllMocks())

  test.each([
    ['an admin who is signed in', 'root', null, true],
    ['a token that may run the server', 'root', ['read', 'write:social', 'admin'], true],
    ['a token of an admin without that', 'root', ['read', 'write:social'], false],
    ['a request nobody said the scopes of', 'root', undefined, false],
    ['anyone else', 'alice', null, false],
    ['a token that says admin, of someone who is none', 'alice', ['admin'], false],
  ] as const)('%s', async (_name, user, scopes, moderates) => {
    expect(await send(user, scopes)).toEqual([moderates, moderates, moderates])
  })
})
