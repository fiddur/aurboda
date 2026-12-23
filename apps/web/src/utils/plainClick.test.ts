import { describe, expect, it, vi } from 'vitest'

import { claimClick, isPlainLeftClick } from './plainClick'

const click = (overrides: Partial<Parameters<typeof isPlainLeftClick>[0]> = {}) => ({
  button: 0,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
  ...overrides,
})

describe('isPlainLeftClick', () => {
  it('accepts a primary click without modifiers', () => {
    expect(isPlainLeftClick(click())).toBe(true)
  })

  it('rejects the middle and right buttons', () => {
    expect(isPlainLeftClick(click({ button: 1 }))).toBe(false)
    expect(isPlainLeftClick(click({ button: 2 }))).toBe(false)
  })

  it.each(['ctrlKey', 'metaKey', 'shiftKey', 'altKey'] as const)('rejects a click with %s held', (key) => {
    expect(isPlainLeftClick(click({ [key]: true }))).toBe(false)
  })

  it('rejects a click another handler already took', () => {
    expect(isPlainLeftClick(click({ defaultPrevented: true }))).toBe(false)
  })
})

describe('claimClick', () => {
  it('stops both the default action and the bubbling to the router', () => {
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() }
    claimClick(event)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(event.stopPropagation).toHaveBeenCalled()
  })
})
