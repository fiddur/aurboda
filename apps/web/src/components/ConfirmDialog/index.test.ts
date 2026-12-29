// @vitest-environment jsdom
import type { signal as createSignal } from '@preact/signals'

import { h, render } from 'preact'
import { LocationProvider, useLocation } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = await vi.hoisted(async () => {
  const { signal }: { signal: typeof createSignal } = await import('@preact/signals')
  return {
    auth: signal<{ token?: string; user?: string }>({}),
    fetchConfirmation: vi.fn(),
    isEmbedded: vi.fn(() => false),
    requestPasskeySession: vi.fn(),
    requestPasswordSession: vi.fn(),
  }
})
vi.mock('../../embed', () => mocks)
vi.mock('../../state/auth', () => mocks)
vi.mock('../../state/api/confirmation', () => mocks)

import { APP_CANNOT_ASK, BROWSER_WITHOUT_PASSKEYS } from './confirm-view'
import { askToConfirm, ConfirmDialog } from './index'

const REFUSAL = 'Log out, log in again.'
const alice = { is_admin: false, token: 'new', user: 'alice' }
const root = document.createElement('div')

let route: ReturnType<typeof useLocation>['route']
const Page = () => {
  route = useLocation().route
  return h(ConfirmDialog, null)
}

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))
const dialog = () => root.querySelector('dialog')
const field = () => root.querySelector<HTMLInputElement>('#confirm-dialog-password')!
const button = (text: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === text)!
const alertText = () => root.querySelector('[role=alert]')?.textContent
const press = async (text: string) => {
  act(() => button(text).click())
  await settle()
}
const type = (text: string) => {
  field().value = text
}

const ask = async (ways: object = { passkey: true, password: true, providers: [] }) => {
  mocks.fetchConfirmation.mockResolvedValue(ways)
  const answered = vi.fn()
  act(() => void askToConfirm('alice', REFUSAL).then(answered))
  await settle()
  return answered
}

beforeEach(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function close() {
    this.open = false
    setTimeout(() => this.dispatchEvent(new Event('close')))
  }
  vi.stubGlobal('PublicKeyCredential', class {})
  mocks.auth.value = { token: 'old', user: 'alice' }
  document.body.append(root)
  history.replaceState(null, '', '/settings')
  act(() => render(h(LocationProvider, null, h(Page, null)), root))
})
afterEach(() => {
  if (dialog()) act(() => button('Cancel').click())
  render(null, root)
  root.remove()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('is not there, and asks the server nothing, until it is needed', async () => {
  await settle()
  expect(root.innerHTML).toBe('')
  expect(mocks.fetchConfirmation).not.toHaveBeenCalled()
})

describe('until the ways to confirm are known', () => {
  const LOADING = () => root.querySelector('[role=status]')?.textContent

  it('has the focus itself, so Enter cancels nothing, and says it is loading when that takes a while', async () => {
    let answer: (ways: object) => void = () => {}
    mocks.fetchConfirmation.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    act(() => void askToConfirm('alice', REFUSAL))
    await settle()
    expect(document.activeElement).toBe(dialog())
    expect(LOADING()).toBe('')
    await vi.waitFor(() => expect(LOADING()).toBe('Loading…'))
    expect(document.activeElement).toBe(dialog())

    answer({ passkey: false, password: true, providers: [] })
    await settle()
    expect(LOADING()).toBeUndefined()
    expect(document.activeElement).toBe(field())
  })
})

describe('with a password', () => {
  it('answers with the new session and closes', async () => {
    const answered = await ask()
    expect(document.activeElement).toBe(field())
    expect(root.querySelector('label')?.textContent).toBe('Password for alice')
    mocks.requestPasswordSession.mockResolvedValue({ session: alice })
    type('secret')
    await press('Confirm')
    expect(mocks.requestPasswordSession).toHaveBeenCalledExactlyOnceWith('alice', 'secret')
    expect(answered).toHaveBeenCalledExactlyOnceWith(alice)
    expect(dialog()).toBeNull()
  })

  it('keeps and selects what was typed when it is wrong', async () => {
    const answered = await ask()
    mocks.requestPasswordSession.mockResolvedValue({ error: 'unauthorized', status: 401 })
    type('wrong')
    await press('Confirm')
    expect(alertText()).toBe('That password is not right. Try again.')
    expect(field().value).toBe('wrong')
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 5])
    expect(document.activeElement).toBe(field())
    expect(field().getAttribute('aria-describedby')).toBe(root.querySelector('[role=alert]')!.id)
    expect(answered).not.toHaveBeenCalled()
  })

  it('sends it once, and leaves the passkey alone meanwhile', async () => {
    await ask()
    mocks.requestPasswordSession.mockReturnValue(new Promise(() => {}))
    type('secret')
    await press('Confirm')
    await press('Checking…')
    expect(button('Use a passkey').getAttribute('aria-disabled')).toBe('true')
    await press('Use a passkey')
    expect(mocks.requestPasswordSession).toHaveBeenCalledTimes(1)
    expect(mocks.requestPasskeySession).not.toHaveBeenCalled()
  })
})

describe('with a passkey', () => {
  it('starts from its button when there is no password', async () => {
    const answered = await ask({ passkey: true, password: false, providers: [] })
    expect(document.activeElement).toBe(button('Use a passkey'))
    mocks.requestPasskeySession.mockResolvedValue({ session: alice })
    await press('Use a passkey')
    expect(answered).toHaveBeenCalledExactlyOnceWith(alice)
  })

  it('of another account stays open and says whose it is', async () => {
    const answered = await ask()
    mocks.requestPasskeySession.mockResolvedValue({ session: { ...alice, user: 'bob' } })
    await press('Use a passkey')
    expect(alertText()).toBe('That belongs to the account bob. Use one that belongs to alice.')
    expect(answered).not.toHaveBeenCalled()
    expect(dialog()?.open).toBe(true)
  })
})

describe('closing', () => {
  it.each([
    ['Cancel', () => button('Cancel').click()],
    ['Escape', () => dialog()!.close()],
    [
      'signing in to another account',
      () => {
        mocks.auth.value = { token: 'bobs', user: 'bob' }
      },
    ],
  ])('by %s answers null, also while a password is checked', async (_label, close) => {
    const answered = await ask()
    let reply: (result: object) => void = () => {}
    mocks.requestPasswordSession.mockReturnValue(new Promise((resolve) => (reply = resolve)))
    type('secret')
    await press('Confirm')
    act(close)
    await settle()
    reply({ session: alice })
    await settle()
    expect(answered).toHaveBeenCalledExactlyOnceWith(null)
    expect(dialog()).toBeNull()
  })

  it.each([
    ['Cancel', () => button('Cancel').click()],
    ['Escape', () => dialog()!.close()],
    [
      'signing out',
      () => {
        mocks.auth.value = {}
      },
    ],
  ])('by %s calls off a passkey that was asked for', async (_label, close) => {
    await ask()
    mocks.requestPasskeySession.mockReturnValue(new Promise(() => {}))
    await press('Use a passkey')
    const [signal] = mocks.requestPasskeySession.mock.calls[0] as [AbortSignal]
    expect(signal.aborted).toBe(false)
    act(close)
    await settle()
    expect(signal.aborted).toBe(true)
  })

  it.each([
    ['going to another page', () => route('/goals')],
    ['the browser’s Back', () => window.dispatchEvent(new PopStateEvent('popstate'))],
  ])('by %s answers null', async (_label, leave) => {
    const answered = await ask()
    act(leave)
    await settle()
    expect(answered).toHaveBeenCalledExactlyOnceWith(null)
    expect(dialog()).toBeNull()
  })

  it.each([
    ['in the address', () => history.replaceState(null, '', '/settings?tab=2#tokens')],
    ['through the router', () => route('/settings?tab=2', true)],
  ])('is not what a page does that writes its own query %s', async (_label, rewrite) => {
    const answered = await ask()
    act(rewrite)
    await settle()
    expect(answered).not.toHaveBeenCalled()
    expect(dialog()?.open).toBe(true)
  })

  it('gives focus back to the button that was pressed, once it is enabled', async () => {
    const pressed = document.body.appendChild(document.createElement('button'))
    pressed.focus()
    pressed.disabled = true
    await ask()
    await press('Cancel')
    expect(document.activeElement).not.toBe(pressed)
    pressed.disabled = false
    await vi.waitFor(() => expect(document.activeElement).toBe(pressed))
    pressed.remove()
  })

  it('gives focus back to a button that lost it by being disabled', async () => {
    const pressed = document.body.appendChild(document.createElement('button'))
    pressed.focus()
    // A browser takes the focus from a disabled button; jsdom does not.
    pressed.addEventListener('blur', () => void (pressed.disabled = true))
    pressed.blur()
    await ask()
    await press('Cancel')
    pressed.disabled = false
    await vi.waitFor(() => expect(document.activeElement).toBe(pressed))
    pressed.remove()
  })

  it('gives focus back to a button that was enabled again while the prompt was open', async () => {
    const pressed = document.body.appendChild(document.createElement('button'))
    pressed.focus()
    pressed.disabled = true
    pressed.blur()
    await ask()
    pressed.disabled = false
    button('Cancel').focus()
    await press('Cancel')
    await vi.waitFor(() => expect(document.activeElement).toBe(pressed))
    pressed.remove()
  })

  it('gives no focus back to a field that was left before', async () => {
    const left = document.body.appendChild(document.createElement('input'))
    left.focus()
    left.blur()
    await ask()
    await press('Cancel')
    expect(document.activeElement).toBe(document.body)
    left.remove()
  })
})

it('offers both ways when the server does not say which there are', async () => {
  mocks.fetchConfirmation.mockRejectedValueOnce(new Error('404'))
  act(() => void askToConfirm('alice', REFUSAL))
  await settle()
  expect([...root.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
    'Confirm',
    'Use a passkey',
    'Cancel',
  ])
})

it.each([
  ['the app', () => void mocks.isEmbedded.mockReturnValueOnce(true), APP_CANNOT_ASK],
  ['a browser without passkeys', () => void vi.unstubAllGlobals(), BROWSER_WITHOUT_PASSKEYS],
])('says what to do instead when %s cannot ask for the only way', async (_label, here, text) => {
  here()
  await ask({ passkey: true, password: false, providers: [] })
  expect(alertText()).toBe(text)
  expect([...root.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Cancel'])
})

it('shows the server’s text when only a provider is linked', async () => {
  await ask({
    passkey: false,
    password: false,
    providers: [{ display_name: 'X', id: 'x', login_hint: null }],
  })
  expect(alertText()).toBe(REFUSAL)
  expect([...root.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Cancel'])
})
