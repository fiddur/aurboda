// @vitest-environment jsdom
import type { RecipeSource } from '@aurboda/api-spec'

import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { describe, expect, it } from 'vitest'

import { RecipeSourceBlock } from './RecipeSourceBlock'

const source: RecipeSource = {
  fetched_at: '2026-12-26T10:00:00.000Z',
  format: 'byggvir',
  host: 'byggvir.example',
  minimum_fields: [],
  nutrition_state: 'at_least',
  url: 'https://byggvir.example/r/buns',
}

const shown = (overrides: Partial<RecipeSource> = {}) => {
  const box = document.createElement('div')
  act(() => render(h(RecipeSourceBlock, { source: { ...source, ...overrides } }), box))
  return box
}

describe('RecipeSourceBlock', () => {
  it('names the site with a link, the label, when it was read and the credit', () => {
    const box = shown()
    expect(box.querySelector('a')?.getAttribute('href')).toBe(source.url)
    expect(box.querySelector('a')?.getAttribute('rel')).toBe('noopener noreferrer')
    expect(box.textContent).toBe(
      'From byggvir.example. Nutrition from Livsmedelsverket, CC BY 4.0. At least, read 2026-12-26.',
    )
  })

  it.each([
    [{ format: 'schema_org', nutrition_state: 'main_only' }, 'Main nutrients only'],
    [{ nutrition_state: 'typed' }, 'Typed numbers'],
  ] as const)("does not credit Byggvir's source for other numbers", (overrides, label) => {
    expect(shown(overrides).textContent).toBe(`From byggvir.example. ${label}, read 2026-12-26.`)
  })
})
