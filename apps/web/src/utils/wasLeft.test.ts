// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest'

import { wasLeft } from './wasLeft'

let field: HTMLInputElement
let seen: boolean[]

beforeEach(() => {
  document.body.innerHTML =
    '<input id="field"><input id="next"><dialog class="confirm-dialog" tabindex="-1"><input id="password"></dialog>'
  field = document.querySelector('#field')!
  seen = []
  field.addEventListener('blur', (e) => seen.push(wasLeft(e)))
  field.focus()
})
afterEach(() => {
  document.body.innerHTML = ''
})

it.each([
  ['a click on nothing', () => field.blur()],
  ['going to the next field', () => document.querySelector<HTMLElement>('#next')!.focus()],
])('is so by %s', (_label, leave) => {
  leave()
  expect(seen).toEqual([true])
})

it('is not so when the window loses the focus, since the field stays the active element', () => {
  field.dispatchEvent(new FocusEvent('blur'))
  expect(seen).toEqual([false])
})

it.each(['.confirm-dialog', '#password'])('is not so when the prompt takes the focus (%s)', (into) => {
  document.querySelector('dialog')!.setAttribute('open', '')
  document.querySelector<HTMLElement>(into)!.focus()
  expect(seen).toEqual([false])
})
