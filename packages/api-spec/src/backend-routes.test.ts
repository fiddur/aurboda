import assert from 'node:assert/strict'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { discoverBackendRoutes, normalizePath } from './backend-routes.ts'

const fixtureSrc = path.join(path.dirname(fileURLToPath(import.meta.url)), 'test-fixtures/backend-routes/src')
const webhookMount = { factory: 'createWebhookRouter', file: 'routes/webhook-router.ts', prefix: '/webhook' }

const withoutManualMount = discoverBackendRoutes(fixtureSrc)
const withManualMount = discoverBackendRoutes(fixtureSrc, { manualMounts: [webhookMount] })
const entries = (routes: { method: string; path: string }[]) => routes.map((r) => `${r.method} ${r.path}`)

describe('discoverBackendRoutes', () => {
  it('follows mounts, nesting, helpers and generic registrations to the full paths', () => {
    assert.deepEqual(entries(withoutManualMount.routes).sort(), [
      'DELETE /parent/child/:childId',
      'GET /health',
      'GET /helpers/c/status',
      'GET /notes/:id',
      'GET /parent/status',
      'GET /version',
      'PATCH /parent/item/:itemId',
      'POST /helpers/a',
      'POST /helpers/b',
      'POST /helpers/c/start',
      'POST /notes',
      'PUT /parent/item/:itemId',
    ])
  })

  it('answers the full prefix of every router', () => {
    assert.deepEqual(withoutManualMount.mounts, ['/', '/notes', '/parent', '/parent/child'])
  })

  it('says where each route is registered', () => {
    const health = withoutManualMount.routes.find((r) => r.path === '/health')
    assert.deepEqual(health, { file: 'setup.ts', line: 4, method: 'GET', path: '/health' })
  })

  it('reports a non-literal path and a router no use() reaches', () => {
    assert.deepEqual([...withoutManualMount.problems].sort(), [
      'broken.ts:4: a router no use() reaches (mount it, or add it to MANUAL_MOUNTS)',
      'broken.ts:5: get() with a path that is not a string literal',
      'routes/webhook-router.ts:4: a router no use() reaches (mount it, or add it to MANUAL_MOUNTS)',
    ])
  })

  it('mounts a router listed as a manual mount', () => {
    assert.ok(entries(withManualMount.routes).includes('GET /webhook'))
    assert.ok(!withManualMount.problems.some((p) => p.startsWith('routes/webhook-router.ts')))
  })

  it('reports a manual mount whose factory is gone', () => {
    const { problems } = discoverBackendRoutes(fixtureSrc, {
      manualMounts: [{ ...webhookMount, factory: 'createRemovedRouter' }],
    })
    assert.ok(
      problems.includes(
        'manual mount: routes/webhook-router.ts exports no router factory createRemovedRouter',
      ),
    )
  })
})

describe('normalizePath', () => {
  it('collapses slashes and drops a trailing one', () => {
    assert.equal(normalizePath('//notes//'), '/notes')
    assert.equal(normalizePath(''), '/')
    assert.equal(normalizePath('//'), '/')
  })
})
