import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  audienceOf,
  isBearerOperation,
  NON_BEARER_AUDIENCES,
  operationKey,
  operationsOf,
} from './endpoint-audience.ts'
import { openApiDocument } from './openapi-document.ts'

const bearer = [{ bearerAuth: [] }]
const operations = operationsOf(openApiDocument.paths)
const list = (entries: string[]) => entries.map((e) => `  ${e}`).join('\n')

describe('audienceOf', () => {
  it('derives admin for a bearer operation under /admin/ and user otherwise', () => {
    assert.equal(audienceOf('/admin/users', 'get', { security: bearer }), 'admin')
    assert.equal(audienceOf('/activities', 'get', { security: bearer }), 'user')
  })

  it('takes an explicit x-audience', () => {
    assert.equal(audienceOf('/status', 'get', { 'x-audience': 'login' }), 'login')
    assert.equal(audienceOf('/elsewhere', 'post', { security: bearer, 'x-audience': 'admin' }), 'admin')
  })

  it('refuses a non-bearer operation without an x-audience, or with an unknown one', () => {
    assert.throws(() => audienceOf('/status', 'get', {}), /GET \/status has no bearerAuth security/)
    assert.throws(() => audienceOf('/status', 'get', { 'x-audience': 'anyone' }), /unknown x-audience/)
  })
})

describe('x-audience in the OpenAPI document', () => {
  it('names an allowed audience on every operation without bearer security', () => {
    const missing = operations
      .filter(({ operation }) => !isBearerOperation(operation))
      .filter(
        ({ operation }) => !(NON_BEARER_AUDIENCES as readonly unknown[]).includes(operation['x-audience']),
      )
      .map(
        ({ method, operation, path }) => `${operationKey(method, path)}: ${String(operation['x-audience'])}`,
      )
    assert.deepEqual(
      missing,
      [],
      `Operations without bearerAuth security need an x-audience, one of ${NON_BEARER_AUDIENCES.join(', ')}:\n${list(missing)}\n` +
        'Add it to the operation object in openapi-document.ts or its openapi-paths module.',
    )
  })

  it('gives a bearer operation no x-audience, or admin', () => {
    const wrong = operations
      .filter(({ operation }) => isBearerOperation(operation))
      .filter(({ operation }) => operation['x-audience'] !== undefined && operation['x-audience'] !== 'admin')
      .map(
        ({ method, operation, path }) => `${operationKey(method, path)}: ${String(operation['x-audience'])}`,
      )
    assert.deepEqual(
      wrong,
      [],
      `A bearer operation's audience is derived (admin under /admin/, user otherwise); only admin may be set:\n${list(wrong)}`,
    )
  })
})
