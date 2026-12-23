import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { setDropboxFolderBodySchema } from './dropbox.ts'

const parse = (folder_path: string) => setDropboxFolderBodySchema.safeParse({ folder_path })

describe('setDropboxFolderBodySchema', () => {
  it('trims and drops trailing slashes', () => {
    assert.deepEqual(parse('  /Apps/WahooFitness/ ').data, { folder_path: '/Apps/WahooFitness' })
  })

  it('keeps the root', () => {
    assert.deepEqual(parse('/').data, { folder_path: '/' })
    assert.deepEqual(parse('//').data, { folder_path: '/' })
  })

  it('refuses a path that does not start with /', () => {
    assert.equal(parse('Apps/WahooFitness').success, false)
    assert.equal(parse('').success, false)
    assert.equal(parse('   ').success, false)
  })
})
