// @vitest-environment jsdom
import { h, render } from 'preact'
import { useEffect, useRef } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BottomSheet } from './BottomSheet'

const root = document.createElement('div')
const onClose = vi.fn()
const dialog = () => root.querySelector('dialog')!
const press = (element: Element) =>
  act(() => void element.dispatchEvent(new Event('mousedown', { bubbles: true })))
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))

beforeEach(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = vi.fn(function showModal(this: HTMLDialogElement) {
    this.open = true
  })
  HTMLDialogElement.prototype.close = function close() {
    this.open = false
    setTimeout(() => this.dispatchEvent(new Event('close')))
  }
  document.body.append(root)
  act(() => render(h(BottomSheet, { children: h('p', null, 'Content'), label: 'Yoga', onClose }), root))
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

describe('BottomSheet', () => {
  it('opens as a modal named by its label', () => {
    expect(HTMLDialogElement.prototype.showModal).toHaveBeenCalledTimes(1)
    expect(dialog().getAttribute('aria-label')).toBe('Yoga')
    expect(dialog().textContent).toBe('YogaContent')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('is open when its content first measures itself', () => {
    const wasOpen = vi.fn()
    const Measures = () => {
      const ref = useRef<HTMLParagraphElement>(null)
      useEffect(() => wasOpen(ref.current?.closest('dialog')?.open), [])
      return h('p', { ref })
    }
    act(() =>
      render(h(BottomSheet, { children: h(Measures, null), key: 'other', label: 'Yoga', onClose }), root),
    )
    expect(wasOpen).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('closes from its close button', async () => {
    act(() => root.querySelector<HTMLButtonElement>('button[aria-label=Close]')!.click())
    await settle()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes from a click on the backdrop', async () => {
    press(dialog())
    act(() => dialog().click())
    await settle()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('stays open for a press that starts inside and ends on the backdrop', async () => {
    press(root.querySelector('p')!)
    act(() => dialog().click())
    await settle()
    expect(dialog().open).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('tells when the browser closes it, as Escape does', () => {
    act(() => void dialog().dispatchEvent(new Event('close')))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('stays open for a click inside', async () => {
    press(root.querySelector('p')!)
    act(() => root.querySelector('p')!.click())
    act(() => root.querySelector<HTMLElement>('.bottom-sheet-body')!.click())
    await settle()
    expect(dialog().open).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
  })
})
