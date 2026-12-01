import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { applyConsumers, readConsumerOperations } from './consumers.ts'

const op = () => ({ responses: {} })

describe('applyConsumers', () => {
  it('marks each operation with the clients that call it, sorted', () => {
    const document = {
      paths: { '/a': { get: op(), post: op() }, '/b/{id}': { delete: op() }, '/c': { get: op() } },
    }
    applyConsumers(document, { android: ['GET /a', 'DELETE /b/{id}'], web: ['GET /a', 'POST /a'] })
    assert.deepEqual(document.paths, {
      '/a': {
        get: { responses: {}, 'x-consumers': ['android', 'web'] },
        post: { responses: {}, 'x-consumers': ['web'] },
      },
      '/b/{id}': { delete: { responses: {}, 'x-consumers': ['android'] } },
      '/c': { get: { responses: {} } },
    })
  })

  it('skips an operation the document does not have', () => {
    const document = { paths: { '/a': { get: op() } } }
    applyConsumers(document, { android: ['GET /gone', 'POST /a'], web: [] })
    assert.deepEqual(document.paths, { '/a': { get: { responses: {} } } })
  })

  it('reads the committed file', () => {
    const consumers = readConsumerOperations()
    assert.ok(Array.isArray(consumers.android))
    assert.ok(Array.isArray(consumers.web))
  })
})
