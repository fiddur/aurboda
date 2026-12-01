import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { mergePaths } from './merge.ts'

const op = (summary: string) => ({ responses: {}, summary })

describe('mergePaths', () => {
  it('joins the methods of one path from several sources', () => {
    assert.deepEqual(
      mergePaths({ '/a': { get: op('get a') } }, { '/a': { post: op('add a') }, '/b': { get: op('get b') } }),
      {
        '/a': { get: op('get a'), post: op('add a') },
        '/b': { get: op('get b') },
      },
    )
  })

  it('refuses an operation defined twice', () => {
    assert.throws(
      () => mergePaths({ '/a': { get: op('one') } }, { '/a': { get: op('two') } }),
      /\/a defines get twice/,
    )
  })
})
