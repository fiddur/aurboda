import { describe, expect, test } from 'vitest'

import { visibleImportLinks } from './importLinks'

describe('visibleImportLinks', () => {
  test('shows the shared food library import to admins only', () => {
    expect(visibleImportLinks(false).map((link) => link.id)).toEqual([
      'cronometer',
      'lab-reports',
      'activitywatch-categories',
    ])
    expect(visibleImportLinks(true).map((link) => link.id)).toContain('livsmedelsverket')
  })
})
