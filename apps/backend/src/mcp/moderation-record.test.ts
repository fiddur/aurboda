import express from 'express'
import supertest from 'supertest'
import { expect, test, vi } from 'vitest'

import type { CentralDb } from '../services/central-db.ts'
import type * as ThreadModule from '../services/challenge-thread.ts'

import { createAuth } from '../auth.ts'
import { createTestApiTokenAuth } from '../test/fake-api-tokens-db.ts'

vi.mock('../services/challenge-thread.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ThreadModule>()),
  setChallengeThreadEntryHidden: vi.fn<typeof ThreadModule.setChallengeThreadEntryHidden>(
    async (_deps, _user, isAdmin) => {
      await isAdmin()
      return { error: 'stub', ok: false, status: 404 }
    },
  ),
}))

const { createMcpRouter } = await import('../mcp.ts')

test.each([
  ['an admin', 'root', ['write:social', 'admin']],
  ['anyone else', 'alice', ['write:social']],
])("a comment hidden in someone else's challenge by a token of %s", async (_name, username, used) => {
  const { apiTokenAuth, rows } = createTestApiTokenAuth([{ token: 'aur_pat_x', username }])
  const app = express()
  app.use(
    '/mcp',
    createMcpRouter(createAuth('test-secret-key-32-bytes-long!!!'), {
      authorizeApiToken: apiTokenAuth.authorizeTools,
      centralDb: { isAdmin: async (name: string) => name === 'root' } as unknown as CentralDb,
      webHost: 'https://aurboda.test',
    }),
  )
  await supertest(app)
    .post('/mcp')
    .set('Accept', 'application/json, text/event-stream')
    .set('Authorization', 'Bearer aur_pat_x')
    .send({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        arguments: {
          challenge_url: 'https://aurboda.test/u/bob/abc',
          entry_id: '00000000-0000-4000-8000-0000000000e1',
        },
        name: 'hide_challenge_comment',
      },
    })
    .expect(200)
  expect(rows[0]!.used_scopes).toEqual(used)
})
