// @vitest-environment jsdom
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { describe, expect, it } from 'vitest'

import { AtLeast } from './AtLeast'

const shown = (minimumFields: string[] | undefined) => {
  const box = document.createElement('div')
  act(() => render(h(AtLeast, { field: 'fat', minimumFields }), box))
  return box
}

describe('AtLeast', () => {
  it('marks a minimum, and says so to a screen reader', () => {
    const box = shown(['fat'])
    expect(box.textContent).toBe('≥ ')
    expect(box.querySelector('span')?.title).toBe('at least')
    expect(box.querySelector('span')?.getAttribute('aria-label')).toBe('at least')
  })

  it.each([[['iron']], [[]], [undefined]])('shows nothing with %j', (fields) => {
    expect(shown(fields).textContent).toBe('')
  })
})
