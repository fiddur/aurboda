import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { GIVE_UP_MS, giveFocusBack, LOOK_EVERY_MS } from './focus-back'

const button = (disabled: boolean) => {
  const state = { disabled, isConnected: true }
  return Object.assign(state, {
    focus: vi.fn(),
    matches: (selector: string) => selector === ':disabled' && state.disabled,
  })
}
const lost = () => true

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('gives focus back at once to what can take it', () => {
  const target = button(false)
  giveFocusBack(target, lost)
  expect(target.focus).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('waits until the button is enabled again', () => {
  const target = button(true)
  giveFocusBack(target, lost)
  vi.advanceTimersByTime(1000)
  expect(target.focus).not.toHaveBeenCalled()
  target.disabled = false
  vi.advanceTimersByTime(LOOK_EVERY_MS)
  expect(target.focus).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('gives up after three seconds', () => {
  const target = button(true)
  giveFocusBack(target, lost)
  vi.advanceTimersByTime(GIVE_UP_MS + LOOK_EVERY_MS)
  expect(vi.getTimerCount()).toBe(0)
  target.disabled = false
  vi.advanceTimersByTime(GIVE_UP_MS)
  expect(target.focus).not.toHaveBeenCalled()
})

it('stops when the element is gone, or focus went somewhere else', () => {
  const gone = button(true)
  giveFocusBack(gone, lost)
  gone.isConnected = false
  const target = button(true)
  let isLost = true
  giveFocusBack(target, () => isLost)
  isLost = false
  vi.advanceTimersByTime(LOOK_EVERY_MS)
  gone.disabled = target.disabled = false
  expect(vi.getTimerCount()).toBe(0)
  expect(gone.focus).not.toHaveBeenCalled()
  expect(target.focus).not.toHaveBeenCalled()
  giveFocusBack(null, lost)
})
