import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { applyMcpTwins, toolsByOperation } from './mcp-twins-apply.ts'

const document = {
  info: { title: 'Tiny', version: '1' },
  openapi: '3.1.0',
  paths: {
    '/items': {
      get: { summary: 'List items' },
      post: { summary: 'Add item' },
    },
    '/items/{id}': {
      delete: { summary: 'Delete item' },
      parameters: [{ in: 'path', name: 'id' }],
    },
  },
}

const twins = {
  add_item: ['POST /items'],
  query_items: ['GET /items'],
  list_items: ['GET /items'],
  missing_item: ['GET /missing'],
}

describe('applyMcpTwins', () => {
  const applied = applyMcpTwins(document, twins)

  it('puts the sorted tool names on each twinned operation', () => {
    assert.deepEqual(applied.paths['/items'], {
      get: { summary: 'List items', 'x-mcp-tools': ['list_items', 'query_items'] },
      post: { summary: 'Add item', 'x-mcp-tools': ['add_item'] },
    })
  })

  it('leaves untwinned operations and path-level fields alone', () => {
    assert.deepEqual(applied.paths['/items/{id}'], document.paths['/items/{id}'])
  })

  it('keeps the rest of the document and does not change the input', () => {
    assert.equal(applied.info, document.info)
    assert.ok(!('x-mcp-tools' in document.paths['/items'].get))
    assert.ok(!('/missing' in applied.paths))
  })
})

describe('toolsByOperation', () => {
  it('inverts the map', () => {
    assert.deepEqual(
      toolsByOperation({ a: ['GET /x', 'POST /x'], b: ['GET /x'] }),
      new Map([
        ['GET /x', ['a', 'b']],
        ['POST /x', ['a']],
      ]),
    )
  })
})
