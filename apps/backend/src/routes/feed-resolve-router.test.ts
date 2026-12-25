import type { TimelineEntry } from '@aurboda/api-spec'
import type { RequestHandler } from 'express'

import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import type { ResolveFediverse } from '../services/feed-resolve.ts'

import { createFeedResolveRouter } from './feed-resolve-router.ts'

const signedIn: RequestHandler = (req, _res, next) => {
  req.user = 'tester'
  next()
}
const signedOut: RequestHandler = (_req, res) => {
  res.status(401).json({ error: 'Unauthorized', success: false })
}

const account = {
  actor_uri: 'https://remote.example/users/alice',
  avatar_url: null,
  display_name: 'Alice',
  following: null,
  handle: '@alice@remote.example',
  is_self: false,
  url: 'https://remote.example/@alice',
}

const post = (body: object, resolve?: ResolveFediverse, auth = signedIn) => {
  const app = express()
  app.use(express.json())
  app.use('/feed/resolve', createFeedResolveRouter(auth, resolve))
  return supertest(app).post('/feed/resolve').send(body)
}

const unused: ResolveFediverse = async () => {
  throw new Error('must not be called')
}

describe('POST /feed/resolve', () => {
  test('answers an account', async () => {
    const calls: string[][] = []
    const res = await post({ uri: ' @alice@remote.example ' }, async (...args) => {
      calls.push(args)
      return { account, kind: 'account', ok: true }
    })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ account, kind: 'account', success: true })
    expect(calls).toEqual([['tester', '@alice@remote.example']])
  })

  test('answers a post', async () => {
    const entry = { id: '00000000-0000-4000-8000-000000000001' } as TimelineEntry
    const res = await post({ uri: 'https://remote.example/notes/1' }, async () => ({
      entry,
      kind: 'post',
      ok: true,
    }))
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ entry, kind: 'post', success: true })
  })

  test.each([400, 404, 422, 502])('passes a %i failure on with its message', async (status) => {
    const res = await post({ uri: 'https://remote.example/x' }, async () => ({
      error: 'No.',
      ok: false,
      status,
    }))
    expect(res.status).toBe(status)
    expect(res.body).toEqual({ error: 'No.', success: false })
  })

  test('401 signed out, before anything is looked up', async () => {
    expect((await post({ uri: 'https://remote.example/x' }, unused, signedOut)).status).toBe(401)
  })

  test.each([{}, { uri: '  ' }, { uri: 7 }, { uri: `https://remote.example/${'x'.repeat(2048)}` }])(
    '400 on a bad body (case %#)',
    async (body) => {
      expect((await post(body, unused)).status).toBe(400)
    },
  )

  test('503 without federation', async () => {
    const res = await post({ uri: 'https://remote.example/x' })
    expect(res.status).toBe(503)
    expect(res.body.success).toBe(false)
  })
})
