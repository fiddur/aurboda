import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { CentralDb } from '../services/central-db.ts'
import type * as ThreadModule from '../services/challenge-thread.ts'

import { createAuth } from '../auth.ts'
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

const { createMcpRouter } = await import('../mcp.ts')

const auth = createAuth('test-secret-key-32-bytes-long!!!')

const build = (username: string, scopes: string[] | null) => {
  const { apiTokenAuth, rows } = createTestApiTokenAuth([{ scopes, token: 'aur_pat_x', username }])
  const app = express()
  app.use(
    '/mcp',
    createMcpRouter(auth, {
      authorizeApiToken: apiTokenAuth.authorizeTools,
      centralDb: { isAdmin: async (name: string) => name === 'root' } as unknown as CentralDb,
      webHost: 'https://aurboda.test',
    }),
  )
  const call = (name: string, args: object = {}, credential = 'aur_pat_x') =>
    supertest(app)
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .set('Authorization', `Bearer ${credential}`)
      .send({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { arguments: { challenge_url: 'https://aurboda.test/u/bob/abc', ...args }, name },
      })
      .expect(200)
  return { call, rows }
}

const HIDE = { entry_id: '00000000-0000-4000-8000-0000000000e1', hidden: true }

beforeEach(() => {
  said.length = 0
})

describe("an admin's say over the comments in someone else's challenge", () => {
  test.each<[string, string, string[] | null, boolean]>([
    ['a token of an admin with full access', 'root', null, true],
    ['a token of an admin that may run the server', 'root', ['read', 'write:social', 'admin'], true],
    ['a token of an admin limited to other things', 'root', ['read', 'write:social'], false],
    ['a token of an admin for the whole account', 'root', ['account'], false],
    ['a token of anyone else', 'alice', null, false],
  ])('%s', async (_name, user, scopes, says) => {
    const { call, rows } = build(user, scopes)
    await call('get_challenge_thread')
    expect(rows[0]!.used_scopes).toEqual(['read'])
    await call('set_challenge_comment_hidden', HIDE)
    expect(rows[0]!.used_scopes).toEqual(['read', 'write:social', ...(says ? ['admin'] : [])])
    await call('set_challenge_comment_hidden', { ...HIDE, hidden: false })
    expect(said).toEqual([says, says, says])
  })

  test('an admin who is signed in', async () => {
    const { call } = build('root', null)
    await call('get_challenge_thread', {}, auth.createToken('root'))
    await call('set_challenge_comment_hidden', HIDE, auth.createToken('root'))
    expect(said).toEqual([true, true])
  })
})
