// @vitest-environment jsdom
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { auth } = vi.hoisted(() => {
  // Node's own localStorage, which is off, hides the one of jsdom.
  const { jsdom } = globalThis as unknown as { jsdom: { window: Window } }
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
  return { auth: { value: { user: 'alice' } } }
})
vi.mock('../../state/auth', () => ({ auth }))
vi.mock('../../state/api', () => ({ addChallengeComment: vi.fn() }))

import { ChallengeCommentComposer } from './ChallengeCommentComposer'

const root = document.createElement('div')
const open = (user: string) => {
  render(null, root)
  auth.value = { user }
  act(() =>
    render(
      h(ChallengeCommentComposer, {
        allowed: ['participants', 'public'],
        challengeUrl: 'https://aurboda.test/u/carol/challenges/run',
        onPosted: vi.fn(),
      }),
      root,
    ),
  )
}
const radio = (label: string) =>
  [...root.querySelectorAll('label')]
    .find((option) => option.textContent?.startsWith(label))!
    .querySelector('input')!

beforeEach(() => document.body.append(root))
afterEach(() => {
  render(null, root)
  root.remove()
})

it('starts at the audience the account chose last, and at the members only for another one', () => {
  open('alice')
  expect(radio('People in the challenge').checked).toBe(true)
  act(() => radio('Public').click())

  open('bob')
  expect(radio('People in the challenge').checked).toBe(true)
  open('alice')
  expect(radio('Public').checked).toBe(true)
})
