import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type * as ThreadModule from '../services/challenge-thread.ts'

import { createAdminSay, createBearerUser } from '../services/bearer-user.ts'
import { createTestApiTokenAuth } from '../test/fake-api-tokens-db.ts'

/** What the service was told of the admin's say, asking for it as for someone who is not the host. */
const said = vi.hoisted(() => [] as (boolean | undefined)[])
vi.mock('../services/challenge-thread.ts', async (importOriginal) => {
  const failure = { error: 'stub', ok: false, status: 404 } as const
  return {
    ...(await importOriginal<typeof ThreadModule>()),
    readChallengeThread: vi.fn<typeof ThreadModule.readChallengeThread>(async (...args) => {
      said.push(args[4])
      return failure
    }),
    setChallengeThreadEntryHidden: vi.fn<typeof ThreadModule.setChallengeThreadEntryHidden>(
      async (_deps, _user, isAdmin) => {
        said.push(await isAdmin())
        return failure
      },
    ),
  }
})

const { createChallengesRouter } = await import('./challenges-router.ts')

const URL_ = 'https://aurboda.test/u/bob/abc'

const build = (user: string, scopes: string[] | null) => {
  const { apiTokenAuth, calls } = createTestApiTokenAuth([{ scopes, token: 'aur_pat_x', username: user }])
  const bearerAuth = createBearerUser({ apiTokens: apiTokenAuth, auth: { getUsernameFromToken: () => user } })
  const app = express()
  app.use(express.json())
  app.use(
    '/challenges',
    createChallengesRouter(
      (req, _res, next) => {
        req.user = user
        next()
      },
      'https://aurboda.test',
      'https://aurboda.test/api',
      async () => ({ challenges: [], errors: [] }) as never,
      { adminSay: createAdminSay(bearerAuth, async (name) => name === 'root') },
    ),
  )
  const http = supertest.agent(app).set('Authorization', 'Bearer aur_pat_x')
  return { http, recorded: () => calls.recorded.flatMap(({ needs }) => needs) }
}

describe("an admin's say over the comments of any challenge", () => {
  beforeEach(() => {
    said.length = 0
  })

  test.each([
    ['a token of an admin with full access', 'root', null, true],
    ['a token of an admin limited to other things', 'root', ['read', 'write:social'], false],
    ['anyone else', 'alice', null, false],
  ])('%s', async (_name, user, scopes, says) => {
    const shown = build(user, scopes)
    await shown.http.get('/challenges/thread').query({ challenge_url: URL_ }).expect(404)
    expect(shown.recorded()).toEqual([])

    const hidden = build(user, scopes)
    await hidden.http.post('/challenges/thread/entries/e1/hidden').send({ challenge_url: URL_ }).expect(404)
    expect(hidden.recorded()).toEqual(says ? ['admin'] : [])

    const unhidden = build(user, scopes)
    await unhidden.http
      .delete('/challenges/thread/entries/e1/hidden')
      .query({ challenge_url: URL_ })
      .expect(404)
    expect(unhidden.recorded()).toEqual(says ? ['admin'] : [])

    expect(said).toEqual([says, says, says])
  })
})
