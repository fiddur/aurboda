import { describe, expect, test } from 'vitest'

import { dropboxFolderError } from './dropbox'

describe('dropboxFolderError', () => {
  test('takes a path that starts with /, also with spaces around it', () => {
    expect(dropboxFolderError('/Apps/WahooFitness')).toBeNull()
    expect(dropboxFolderError('  /  ')).toBeNull()
  })

  test('refuses anything else', () => {
    expect(dropboxFolderError('Apps/WahooFitness')).toContain('starts with /')
    expect(dropboxFolderError('')).toContain('starts with /')
  })
})
