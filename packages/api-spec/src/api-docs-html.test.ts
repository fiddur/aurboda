import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { apiDocsHtml } from './api-docs-html.ts'

describe('apiDocsHtml', () => {
  const html = apiDocsHtml('{"openapi":"3.1.0"}')

  it('loads the viewer script from this site only', () => {
    const sources = [...html.matchAll(/<script[^>]*\ssrc="([^"]*)"/g)].map(([, src]) => src)
    assert.deepEqual(sources, ['/apispec/scalar.js'])
  })

  it('embeds the OpenAPI document', () => {
    assert.ok(html.includes('{"openapi":"3.1.0"}'))
  })
})
