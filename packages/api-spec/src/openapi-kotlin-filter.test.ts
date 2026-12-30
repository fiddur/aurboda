import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isKotlinSkippedPath, kotlinOpenApiDocument } from './openapi-kotlin-filter.ts'

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
const jsonResponse = (schema: object) => ({
  responses: { 200: { content: { 'application/json': { schema } }, description: 'OK' } },
})

const fullDocument = {
  components: {
    responses: { ReadOnly: { content: { 'application/json': { schema: ref('ReadOnlyResponse') } } } },
    schemas: {
      ErrorResponse: { properties: { error: { type: 'string' } }, type: 'object' },
      FeedPost: { properties: { structured: ref('StructuredPayload') }, type: 'object' },
      FeedPostResponse: { properties: { post: ref('FeedPost') }, type: 'object' },
      Person: { properties: { name: { type: 'string' } }, type: 'object' },
      PersonPostsResponse: { items: ref('TimelineEntry'), type: 'array' },
      ReadOnlyResponse: { properties: { error: { type: 'string' } }, type: 'object' },
      Registered: { properties: { visibility: ref('Visibility') }, type: 'object' },
      StructuredPayload: { oneOf: [{ type: 'object' }, { type: 'string' }] },
      TimelineEntry: { properties: { post: ref('FeedPost'), visibility: ref('Visibility') }, type: 'object' },
      Visibility: { enum: ['public', 'followers'], type: 'string' },
    },
  },
  paths: {
    '/feed': { get: jsonResponse(ref('FeedPostResponse')) },
    '/feed/{postId}': {
      delete: { responses: { 402: { $ref: '#/components/responses/ReadOnly' } } },
      get: jsonResponse(ref('FeedPostResponse')),
    },
    '/feed/timeline': { get: jsonResponse(ref('PersonPostsResponse')) },
    '/feeds-elsewhere': { get: jsonResponse(ref('ErrorResponse')) },
    '/people/{id}': {
      get: jsonResponse(ref('Person')),
      patch: { responses: { 402: { $ref: '#/components/responses/ReadOnly' } } },
    },
    '/people/{id}/posts': { get: jsonResponse(ref('PersonPostsResponse')) },
  },
}

describe('isKotlinSkippedPath', () => {
  it('skips the feed and a person’s posts, and nothing that merely starts alike', () => {
    assert.equal(isKotlinSkippedPath('/feed'), true)
    assert.equal(isKotlinSkippedPath('/feed/timeline/{id}/like'), true)
    assert.equal(isKotlinSkippedPath('/people/{id}/posts'), true)
    assert.equal(isKotlinSkippedPath('/feeds-elsewhere'), false)
    assert.equal(isKotlinSkippedPath('/people/{id}'), false)
    assert.equal(isKotlinSkippedPath('/people/{id}/dates'), false)
  })
})

describe('kotlinOpenApiDocument', () => {
  const filtered = kotlinOpenApiDocument(fullDocument)
  const schemaNames = Object.keys(filtered.components.schemas)

  it('leaves the full document describing the feed', () => {
    assert.ok('/feed' in fullDocument.paths)
    assert.ok('/feed/timeline' in fullDocument.paths)
    assert.ok('/people/{id}/posts' in fullDocument.paths)
    assert.ok('FeedPost' in fullDocument.components.schemas)
  })

  it('drops every feed path and a person’s posts', () => {
    assert.deepEqual(Object.keys(filtered.paths).sort(), ['/feeds-elsewhere', '/people/{id}'])
  })

  it('drops the schemas only the skipped paths reached', () => {
    for (const name of [
      'FeedPost',
      'FeedPostResponse',
      'PersonPostsResponse',
      'StructuredPayload',
      'TimelineEntry',
    ]) {
      assert.ok(!schemaNames.includes(name), `${name} should be pruned`)
    }
  })

  it('keeps a schema a kept path reaches, also through a shared component response', () => {
    assert.ok(schemaNames.includes('ErrorResponse'))
    assert.ok(schemaNames.includes('Person'))
    assert.ok(schemaNames.includes('ReadOnlyResponse'))
  })

  it('keeps a registered schema no path reaches, and what it reaches', () => {
    assert.ok(schemaNames.includes('Registered'))
    assert.ok(schemaNames.includes('Visibility'))
  })

  it('leaves the other components alone', () => {
    assert.deepEqual(filtered.components.responses, fullDocument.components.responses)
  })
})

describe('kotlinOpenApiDocument and defaults', () => {
  const withDefaults = {
    components: {
      schemas: {
        AllDefaulted: {
          properties: { pages: { default: [], items: { type: 'string' }, type: 'array' } },
          required: ['pages'],
          type: 'object',
        },
        Settings: {
          properties: {
            enabled: { default: false, type: 'boolean' },
            id: { default: '00000000-0000-0000-0000-000000000000', format: 'uuid', type: 'string' },
            limit: { default: 3, type: 'number' },
            mode: { default: 'a', enum: ['a', 'b'], type: 'string' },
            name: { type: 'string' },
            nullable: { anyOf: [{ type: 'string' }, { type: 'null' }], default: null },
            pages: { default: [], items: { type: 'string' }, type: 'array' },
            since: { default: '2026-01-01T00:00:00Z', format: 'date-time', type: 'string' },
            source: { $ref: '#/components/schemas/Source', default: 'default' },
          },
          required: ['enabled', 'id', 'limit', 'mode', 'name', 'nullable', 'pages', 'since', 'source'],
          type: 'object',
        },
        Source: { enum: ['default', 'custom'], type: 'string' },
      },
    },
    paths: {
      '/all': { get: jsonResponse(ref('AllDefaulted')) },
      '/settings': { get: jsonResponse(ref('Settings')) },
    },
  }
  const schemas = kotlinOpenApiDocument(withDefaults).components.schemas as Record<
    string,
    Record<string, unknown>
  >

  it('drops a defaulted $ref, array or nullable from required', () => {
    const required = schemas.Settings.required as string[]
    for (const name of ['nullable', 'pages', 'source']) {
      assert.ok(!required.includes(name), `${name} stays required`)
    }
  })

  it('keeps a defaulted boolean, number, inline enum or formatted string, and a property without a default', () => {
    assert.deepEqual(schemas.Settings.required, ['enabled', 'id', 'limit', 'mode', 'name', 'since'])
  })

  it('removes a required list that ends up empty', () => {
    assert.ok(!('required' in schemas.AllDefaulted))
    assert.deepEqual(schemas.AllDefaulted.properties, withDefaults.components.schemas.AllDefaulted.properties)
  })

  it('leaves the input document alone', () => {
    assert.deepEqual(withDefaults.components.schemas.AllDefaulted.required, ['pages'])
  })
})

describe('kotlinOpenApiDocument with an assessment challenge', () => {
  it('leaves the scorecard out of the spec, with what only it reached', () => {
    const { schemas } = kotlinOpenApiDocument({
      components: {
        schemas: {
          Card: { properties: { name: { type: 'string' } }, type: 'object' },
          ChallengeSpec: {
            properties: { scorecard: ref('Card'), unit: { type: 'string' } },
            required: ['unit'],
            type: 'object',
          },
        },
      },
      paths: { '/challenges': { get: jsonResponse(ref('ChallengeSpec')) } },
    }).components
    assert.deepEqual(schemas, {
      ChallengeSpec: { properties: { unit: { type: 'string' } }, required: ['unit'], type: 'object' },
    })
  })
})
