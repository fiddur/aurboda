import { type MastodonStatus, oauthScopes } from '@aurboda/api-spec'
import express from 'express'
import { createHash, randomUUID } from 'node:crypto'
import supertest from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import type { FeedPostRecord } from '../db/index.ts'
import type { AccountGate } from '../services/account-gate.ts'
import type { PublishReply } from '../services/feed-reactions.ts'
import type { StatusDeps } from '../services/mastodon/statuses.ts'

import { createScopedAuth } from '../api/scoped-auth.ts'
import { createAuth } from '../auth.ts'
import { errorResponseBody, isHttpError } from '../http-error.ts'
import { authorizeClient } from '../services/oauth.ts'
import { createFakeOAuthDb } from '../test/fake-oauth-db.ts'
import { createFakeStatusStore } from '../test/fake-status-store.ts'
import { createMastodonApiRouter } from './mastodon-api-router.ts'
import { createOAuthAppsRouter } from './oauth-apps-router.ts'
import { createOAuthRouter } from './oauth-router.ts'

const ORIGIN = 'https://aurboda.example'
const redirect_uri = 'https://comments.example/callback'
const code_verifier = 'a-code-verifier-that-is-long-enough'
const code_challenge = createHash('sha256').update(code_verifier).digest('base64url')
const NOT_FOUND = { error: 'Record not found' }

const setup = ({
  accountGate,
  deletedUsers = [],
  statuses = {},
}: {
  accountGate?: AccountGate
  deletedUsers?: string[]
  statuses?: Partial<StatusDeps>
} = {}) => {
  const { centralDb } = createFakeOAuthDb()
  const oauth = { centralDb }
  const fake = createFakeStatusStore(['alice', 'bob'])
  const delivered: string[] = []
  const audited: string[] = []
  const replace = (user: string, id: string, by: FeedPostRecord[]) => {
    const own = fake.posts.get(user) ?? []
    const at = own.findIndex((post) => post.id === id)
    if (at >= 0) own.splice(at, 1, ...by)
    return at >= 0
  }
  const publishReply: PublishReply = async (user, target, body, store) => {
    const stored = await store?.(user, {
      ...body,
      in_reply_to_actor_uri: target.actor_uri,
      in_reply_to_handle: target.handle,
      in_reply_to_uri: target.object_uri,
    })
    if (!stored) return { error: 'no store', ok: false, status: 502 }
    if (stored.created) delivered.push(stored.record.id)
    return { ok: true, record: stored.record }
  }
  const isDeletedUser = (user: string) => deletedUsers.includes(user)

  const app = express()
  app.use(createOAuthRouter({ centralDb, webHost: ORIGIN }))
  app.use(createOAuthAppsRouter(oauth))
  app.use(
    createMastodonApiRouter({
      audit: (user, message, details) =>
        void audited.push(`${user}: ${message} ${String(details.status_id)}`),
      domain: 'aurboda.example',
      scopedAuth: createScopedAuth({ accountGate, isDeletedUser, oauth }),
      statuses: {
        deliverText: (_user, post) => void delivered.push(post.id),
        editPost: async (user, post, message) => {
          const record = { ...post, message, updated_at: new Date(post.updated_at.getTime() + 1000) }
          replace(user, post.id, [record])
          return { ok: true, record }
        },
        isDeletedUser,
        origin: ORIGIN,
        publishReply,
        removePost: async (user, post) => replace(user, post.id, []),
        store: fake.store,
        ...statuses,
      },
      version: '1.2.3',
    }),
  )
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = isHttpError(err) ? err.status : 500
    res.status(status).json(errorResponseBody(err, status))
  })
  const http = supertest(app)

  const codeFor = async (client_id: string, username: string, scope?: string) => {
    const allowed = await authorizeClient(oauth, {
      client_id,
      code_challenge,
      code_challenge_method: 'S256',
      redirect_uri,
      scope,
      username,
    })
    if (!allowed.ok) throw new Error(allowed.error)
    return new URL(allowed.redirect_url).searchParams.get('code') ?? ''
  }
  const connect = async (username = 'alice', scopes: string = oauthScopes.join(' ')) => {
    const { body } = await http
      .post('/v1/apps')
      .send({ client_name: 'Comments', redirect_uris: redirect_uri, scopes })
    const { client_id, client_secret } = body as { client_id: string; client_secret: string }
    const code = await codeFor(client_id, username, scopes)
    const res = await http
      .post('/oauth/token')
      .type('form')
      .send({ client_id, client_secret, code, code_verifier, grant_type: 'authorization_code', redirect_uri })
    return res.body.access_token as string
  }
  const mcpToken = async () => {
    const { body } = await http
      .post('/register')
      .send({ client_name: 'Claude', redirect_uris: [redirect_uri] })
    const code = await codeFor(body.client_id, 'alice')
    const res = await http.post('/token').type('form').send({
      client_id: body.client_id,
      code,
      code_verifier,
      grant_type: 'authorization_code',
      redirect_uri,
    })
    return res.body.access_token as string
  }
  const as = (token: string) => ({
    delete: (id: string) => http.delete(`/v1/statuses/${id}`).set('Authorization', `Bearer ${token}`),
    post: (body: object, key?: string) =>
      http
        .post('/v1/statuses')
        .set('Authorization', `Bearer ${token}`)
        .set(key === undefined ? {} : { 'Idempotency-Key': key })
        .send(body),
    put: (id: string, body: object) =>
      http.put(`/v1/statuses/${id}`).set('Authorization', `Bearer ${token}`).send(body),
    whoAmI: () => http.get('/v1/accounts/verify_credentials').set('Authorization', `Bearer ${token}`),
  })
  return { ...fake, as, audited, connect, delivered, http, mcpToken }
}

describe('a comment server that a person connected', () => {
  test('publishes once, edits, is answered, and deletes', async () => {
    const { addHeld, as, audited, connect, delivered, http } = setup()
    const alice = as(await connect())

    const me = await alice.whoAmI()
    expect(me.status).toBe(200)
    expect(me.headers['cache-control']).toBe('no-store')
    expect(me.body).toMatchObject({ acct: 'alice', id: 'alice', url: `${ORIGIN}/u/alice` })

    const body = { language: 'en', status: 'A comment', visibility: 'public' }
    const posted = await alice.post(body, 'key-1')
    expect(posted.status).toBe(200)
    const { id, uri } = posted.body as MastodonStatus
    expect(uri).toBe(`${ORIGIN}/users/alice/feed/${id.slice('alice.'.length)}`)
    const repeated = await alice.post(body, 'key-1')
    expect(repeated.body).toEqual(posted.body)
    expect(delivered).toHaveLength(1)

    const edited = await alice.put(id, { language: 'en', status: 'A better comment' })
    expect(edited.body).toMatchObject({
      content: '<p>A better comment</p>',
      edited_at: expect.any(String),
      id,
    })

    const held = addHeld('alice', { in_reply_to_uri: uri })
    const answer = await alice.post({ in_reply_to_id: id, status: 'And more' })
    expect(answer.body).toMatchObject({ content: '<p>And more</p>', in_reply_to_id: id })
    const context = await http.get(`/v1/statuses/${id}/context`)
    expect(context.status).toBe(200)
    expect(context.body.ancestors).toEqual([])
    const below = (context.body.descendants as MastodonStatus[]).map((status) => status.id)
    expect(new Set(below)).toEqual(new Set([`r.alice.${held.id}`, answer.body.id]))
    expect((await http.get(`/v1/statuses/${id}`)).body).toEqual(edited.body)

    expect((await alice.delete(id)).body.id).toBe(id)
    for (const res of [
      await http.get(`/v1/statuses/${id}`),
      await http.get(`/v1/statuses/${id}/context`),
      await alice.put(id, { status: 'x' }),
      await alice.delete(id),
    ]) {
      expect([res.status, res.body]).toEqual([404, NOT_FOUND])
    }
    expect(audited).toEqual([
      `alice: Post published by a connected app ${id}`,
      `alice: Post published by a connected app ${id}`,
      `alice: Post edited by a connected app ${id}`,
      `alice: Post published by a connected app ${answer.body.id}`,
      `alice: Post deleted by a connected app ${id}`,
    ])
  })

  test('takes a form as well as JSON', async () => {
    const { as, connect } = setup()
    const res = await as(await connect())
      .post({})
      .type('form')
      .send('status=From+a+form&visibility=unlisted')
    expect(res.body).toMatchObject({ content: '<p>From a form</p>', visibility: 'unlisted' })
  })

  test('touches neither what another app made nor another person’s posts', async () => {
    const { addPost, as, connect } = setup()
    const { body } = await as(await connect()).post({ status: 'By the first app' })
    const other = as(await connect())
    for (const [id, status] of [
      [body.id, 403],
      [`alice.${addPost('alice').id}`, 403],
      [`bob.${addPost('bob').id}`, 404],
    ] as const) {
      expect((await other.put(id, { status: 'Mine now' })).status).toBe(status)
      expect((await other.delete(id)).status).toBe(status)
    }
  })

  test.each([
    [{}, 'status must be a text of 1 to 2000 characters'],
    [{ status: ' ' }, 'status must be a text of 1 to 2000 characters'],
    [{ status: 'x'.repeat(2001) }, 'status must be a text of 1 to 2000 characters'],
    [{ status: 'Hi', visibility: 'direct' }, 'visibility must be public, unlisted or private'],
    [
      { in_reply_to_id: `alice.${randomUUID()}`, status: 'Hi' },
      'in_reply_to_id names no public status of this server',
    ],
  ])('is refused %j with a 422', async (body, error) => {
    const { as, connect, posts } = setup()
    const res = await as(await connect()).post(body)
    expect([res.status, res.body]).toEqual([422, { error }])
    expect(posts.get('alice')).toEqual([])
  })

  test('is refused an answer to a followers-only post', async () => {
    const { addPost, as, connect } = setup()
    const in_reply_to_id = `bob.${addPost('bob', { visibility: 'followers' }).id}`
    expect((await as(await connect()).post({ in_reply_to_id, status: 'Hi' })).status).toBe(422)
  })

  test('does not get back a body that cannot be read', async () => {
    const { connect, http } = setup()
    const res = await http
      .post('/v1/statuses')
      .set('Authorization', `Bearer ${await connect()}`)
      .set('Content-Type', 'application/json')
      .send('status=s3cret')
    expect([res.status, res.body]).toEqual([400, { error: 'The request body could not be read' }])
  })
})

describe('the token', () => {
  const everyAuthenticatedRoute = async (http: ReturnType<typeof setup>['http'], authorization?: string) => {
    const id = `alice.${randomUUID()}`
    const requests = [
      http.get('/v1/accounts/verify_credentials'),
      http.post('/v1/statuses').send({ status: 'Hi' }),
      http.put(`/v1/statuses/${id}`).send({ status: 'Hi' }),
      http.delete(`/v1/statuses/${id}`),
    ]
    const answers = []
    for (const request of requests) {
      answers.push(
        await (authorization === undefined ? request : request.set('Authorization', authorization)),
      )
    }
    return answers.map((res) => [res.status, res.body] as const)
  }
  const INVALID = [401, { error: 'The access token is invalid' }]

  test('is required, and only an app’s own token will do', async () => {
    const { http, mcpToken, posts } = setup()
    const session = createAuth('x'.repeat(32)).createToken('alice')
    for (const authorization of [
      undefined,
      `Bearer ${session}`,
      'Bearer aur_pat_0123456789abcdef',
      `Bearer ${await mcpToken()}`,
      'Bearer aur_at_unknown',
      'Basic YWxpY2U6cHc=',
    ]) {
      expect(await everyAuthenticatedRoute(http, authorization)).toEqual([INVALID, INVALID, INVALID, INVALID])
    }
    expect(posts.get('alice')).toEqual([])
  })

  test('opens what its scopes name', async () => {
    const { as, connect, http } = setup()
    const id = `alice.${randomUUID()}`
    for (const scope of ['profile', 'read:accounts']) {
      const reader = as(await connect('alice', scope))
      expect((await reader.whoAmI()).status).toBe(200)
      for (const res of [
        await reader.post({ status: 'Hi' }),
        await reader.put(id, { status: 'Hi' }),
        await reader.delete(id),
      ]) {
        expect([res.status, res.body]).toEqual([
          403,
          { error: 'This action is outside the authorized scopes' },
        ])
      }
    }
    const writer = await connect('alice', 'write:statuses')
    expect((await as(writer).whoAmI()).status).toBe(403)
    expect((await http.get(`/v1/statuses/${id}`).set('Authorization', `Bearer ${writer}`)).status).toBe(404)
  })

  test('of a deleted user is refused', async () => {
    const { connect, http } = setup({ deletedUsers: ['alice'] })
    const authorization = `Bearer ${await connect()}`
    expect(await everyAuthenticatedRoute(http, authorization)).toEqual([INVALID, INVALID, INVALID, INVALID])
  })

  test('of a read-only account still reads, and publishes nothing', async () => {
    const refusal = vi.fn(async () => ({
      error: 'This account is read-only',
      payment_url: 'https://pay.example',
    }))
    const { connect, http } = setup({ accountGate: { refusal } as unknown as AccountGate })
    const [me, ...writes] = await everyAuthenticatedRoute(http, `Bearer ${await connect()}`)
    expect(me[0]).toBe(200)
    const readOnly = [402, { error: 'This account is read-only' }]
    expect(writes).toEqual([readOnly, readOnly, readOnly])
  })
})

test('GET /v2/instance tells an app the domain and the longest status', async () => {
  const res = await setup().http.get('/v2/instance')
  expect(res.body).toEqual({
    configuration: { statuses: { max_characters: 2000 } },
    domain: 'aurboda.example',
    title: 'Aurboda',
    version: '1.2.3',
  })
})

test('a failed read is a 5xx, never the 404 that says a post is gone', async () => {
  const { store } = createFakeStatusStore([])
  const { http } = setup({
    statuses: { store: { ...store, getPost: async () => Promise.reject(new Error('connection refused')) } },
  })
  const id = `alice.${randomUUID()}`
  expect((await http.get(`/v1/statuses/${id}`)).status).toBe(500)
  expect((await http.get(`/v1/statuses/${id}/context`)).status).toBe(500)
})
