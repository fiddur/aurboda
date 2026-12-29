// @vitest-environment jsdom
import type { signal as createSignal } from '@preact/signals'
import type { AxiosResponse } from 'axios'

import { AxiosError } from 'axios'
import { h, render } from 'preact'
import { LocationProvider, useLocation } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = await vi.hoisted(async () => {
  const { signal }: { signal: typeof createSignal } = await import('@preact/signals')
  const auth = signal<{ token?: string; user?: string }>({})
  return {
    auth,
    canConfirmNatively: () => false,
    fetchConfirmation: vi.fn(),
    isEmbedded: vi.fn(() => false),
    readNativeAuth: () => auth.value,
    requestAccountRecovery: vi.fn(),
    requestPasskeySession: vi.fn(),
    requestPasswordSession: vi.fn(),
    startConfirmationWait: vi.fn(),
    storedAuth: vi.fn(() => auth.value),
  }
})
vi.mock('../../embed', () => mocks)
vi.mock('../../state/auth', () => mocks)
vi.mock('../../state/api/account-email', () => mocks)
vi.mock('../../state/api/confirmation', () => mocks)

import { APP_CANNOT_ASK, BROWSER_WITHOUT_PASSKEYS } from './confirm-view'
import { askToConfirm, ConfirmDialog } from './index'

const REFUSAL = 'Log out, log in again.'
const WAIT = 'Start the wait'
const LINK = 'Email me a link'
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

const browser = new Map<string, string>()

const google = { display_name: 'Google', id: 'google', login_hint: null }
const link = (text: string) => [...root.querySelectorAll('a')].find((a) => a.textContent?.includes(text))

const click = (text: string) => act(() => void link(text)?.click())
/** What goes with the link to the provider, and comes back with the sign-in there. */
const ownId = () =>
  new URL(link('Google')?.href ?? '', window.location.origin).searchParams.get('prompt') ?? ''

/** Another tab stores `session`; this one hears of it. */
const storeElsewhere = async (session: object, heard: Event = new StorageEvent('storage')) => {
  mocks.storedAuth.mockReturnValue(session)
  act(() => void (heard.type === 'visibilitychange' ? document : window).dispatchEvent(heard))
  await settle()
}

/** The server says of the tokens in `confirmed` that they are. */
const ask = async (
  ways: object = { passkey: true, password: true, providers: [] },
  confirmed = new Set<string>(),
) => {
  mocks.fetchConfirmation.mockImplementation(async (token: string) => ({
    ...ways,
    confirmed_until: confirmed.has(token) ? '2027-01-01T00:00:00.000Z' : null,
  }))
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
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => browser.get(key) ?? null,
    setItem: (key: string, value: string) => void browser.set(key, value),
  })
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
  mocks.storedAuth.mockReset()
  browser.clear()
})

it('is not there, and asks the server nothing, until it is needed', async () => {
  await settle()
  expect(root.innerHTML).toBe('')
  expect(mocks.fetchConfirmation).not.toHaveBeenCalled()
})

describe('until the ways to confirm are known', () => {
  const LOADING = () => root.querySelector('.confirm-dialog-loading')?.textContent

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

describe('with a linked provider', () => {
  const ONLY = { passkey: false, password: false, providers: [google] }
  const WAITING = 'Finish in the new tab. This page goes on by itself.'
  const status = () => root.querySelector('[role=status]')?.textContent
  /** The tab that the prompt opened comes back from the provider with `session`. */
  const finishOwn = (session: object, heard?: Event) =>
    storeElsewhere({ ...session, confirmed_for: ownId() }, heard)

  it('opens it in a new tab, and says so', async () => {
    const answered = await ask(ONLY)
    const opens = link('Google')!
    expect(document.activeElement).toBe(opens)
    expect(opens.textContent).toBe('Continue with Google (opens in a new tab)')
    expect([opens.getAttribute('href'), opens.target, opens.rel]).toEqual([
      `/confirm/oidc?provider=google&prompt=${ownId()}`,
      '_blank',
      'opener',
    ])
    expect(status()).toBe('')
    expect(link('Continue in this tab')).toBeUndefined()
    expect(mocks.fetchConfirmation).toHaveBeenCalledExactlyOnceWith('old')

    click('Google')
    expect(status()).toBe(WAITING)
    expect(link('Continue in this tab')!.getAttribute('href')).toBe('/confirm/oidc?provider=google&here=1')
    expect(root.textContent).toContain('What you typed here and did not save will be lost.')
    expect(dialog()?.open).toBe(true)
    expect(answered).not.toHaveBeenCalled()
  })

  it('has an id that no other prompt has, also without HTTPS', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
    await ask(ONLY)
    const first = ownId()
    await press('Cancel')
    await ask(ONLY)
    expect(first).toMatch(/^[\da-f-]{32,}$/)
    expect(ownId()).toMatch(/^[\da-f-]{32,}$/)
    expect(ownId()).not.toBe(first)
  })

  it('leaves the other ways usable meanwhile', async () => {
    const answered = await ask({ passkey: true, password: true, providers: [google] })
    expect(document.activeElement).toBe(field())
    click('Google')
    mocks.requestPasswordSession.mockResolvedValue({ session: alice })
    type('secret')
    await press('Confirm')
    expect(answered).toHaveBeenCalledExactlyOnceWith(alice)
  })

  it('does not open for an Enter that is still held down', async () => {
    await ask(ONLY)
    const enter = (repeat: boolean) =>
      new KeyboardEvent('keydown', { cancelable: true, key: 'Enter', repeat })
    expect(link('Google')!.dispatchEvent(enter(true))).toBe(false)
    expect(link('Google')!.dispatchEvent(enter(false))).toBe(true)
  })

  it('can go on in this tab, which leaves the page and remembers it', async () => {
    history.replaceState(null, '', '/settings?tab=2#tokens')
    const answered = await ask(ONLY)
    click('Google')
    click('Continue in this tab')
    await settle()
    expect([...browser.values()]).toEqual(['/settings?tab=2#tokens'])
    expect(window.location.pathname + window.location.search).toBe('/confirm/oidc?provider=google&here=1')
    expect(answered).toHaveBeenCalledExactlyOnceWith(null)
  })

  it.each([
    ['at once', new StorageEvent('storage')],
    ['when the window gets the focus', new FocusEvent('focus')],
    ['when the tab is shown', new Event('visibilitychange')],
  ])('goes on %s after its own sign-in, which it then forgets', async (_label, heard) => {
    const answered = await ask(ONLY, new Set(['new']))
    click('Google')
    const id = ownId()
    await finishOwn({ ...alice, token_renewed_at: 5 }, heard)
    expect(answered).toHaveBeenCalledExactlyOnceWith({ ...alice, confirmed_for: id, token_renewed_at: 5 })
    expect(dialog()).toBeNull()
  })

  it('stays open, with what was typed, for a session that was only renewed, and asks about it once', async () => {
    const answered = await ask({ ...ONLY, password: true }, new Set(['new']))
    type('sec')
    mocks.fetchConfirmation.mockClear()
    await storeElsewhere({ token: 'renewed', user: 'alice' })
    await storeElsewhere({ token: 'renewed', user: 'alice' }, new FocusEvent('focus'))
    expect(mocks.fetchConfirmation).toHaveBeenCalledExactlyOnceWith('renewed')
    expect(field().value).toBe('sec')
    expect(answered).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(field())
    await finishOwn(alice)
    expect(answered).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(alice))
  })

  it.each([
    ['another account', { token: 'new', user: 'bob' }],
    ['nobody', {}],
  ])('is not offered, and not waited for, while the browser holds %s', async (_label, session) => {
    const answered = await ask(ONLY, new Set(['new']))
    mocks.fetchConfirmation.mockClear()
    await storeElsewhere(session)
    expect(link('Google')).toBeUndefined()
    expect(alertText()).toBe(REFUSAL)
    expect(mocks.fetchConfirmation).not.toHaveBeenCalled()
    await storeElsewhere({ token: 'old', user: 'alice' })
    expect(link('Google')).toBeDefined()
    expect(answered).not.toHaveBeenCalled()
  })

  it('says when the server does not answer, and asks again when the window gets the focus', async () => {
    const answered = await ask(ONLY, new Set(['new']))
    click('Google')
    mocks.fetchConfirmation.mockRejectedValueOnce(new Error('Network Error'))
    await finishOwn(alice)
    expect(alertText()).toBe('The server did not answer. Try again.')
    expect(answered).not.toHaveBeenCalled()
    await finishOwn(alice, new FocusEvent('focus'))
    expect(answered).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(alice))
  })

  it('forgets that, and a password that was not right, when it is opened again', async () => {
    await ask({ ...ONLY, password: true })
    mocks.requestPasswordSession.mockResolvedValue({ error: 'unauthorized', status: 401 })
    type('wrong')
    await press('Confirm')
    expect(alertText()).toBe('That password is not right. Try again.')
    click('Google')
    expect(alertText()).toBeUndefined()
    mocks.fetchConfirmation.mockRejectedValueOnce(new Error('Network Error'))
    await storeElsewhere(alice)
    expect(alertText()).toBe('The server did not answer. Try again.')
    click('Google')
    expect(alertText()).toBeUndefined()
  })

  it.each([
    ['the password when there is one', { ...ONLY, password: true }, () => field()],
    ['the prompt itself when nothing is left', ONLY, () => dialog()],
  ])('hands the focus to %s as the link goes away', async (_label, ways, next) => {
    await ask(ways)
    act(() => link('Google')?.focus())
    await storeElsewhere({ token: 'bobs', user: 'bob' })
    expect(link('Google')).toBeUndefined()
    expect(document.activeElement).toBe(next())
    act(() => button('Cancel').focus())
    await storeElsewhere({ token: 'old', user: 'alice' })
    expect(link('Google')).toBeDefined()
    expect(document.activeElement).toBe(button('Cancel'))
  })

  it.each([
    ['Cancel', () => button('Cancel').click()],
    ['going to another page', () => route('/goals')],
    ['leaving the site', () => window.dispatchEvent(new Event('pagehide'))],
  ])('is not waited for after %s', async (_label, leave) => {
    const answered = await ask(ONLY, new Set(['new']))
    click('Google')
    const own = { ...alice, confirmed_for: ownId() }
    act(leave)
    await settle()
    mocks.fetchConfirmation.mockClear()
    await storeElsewhere(own)
    await storeElsewhere(own, new FocusEvent('focus'))
    await storeElsewhere(own, new Event('visibilitychange'))
    expect(mocks.fetchConfirmation).not.toHaveBeenCalled()
    expect(answered).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('changes nothing any more when Cancel comes before the server’s word on the session', async () => {
    const answered = await ask(ONLY)
    let reply: (result: object) => void = () => {}
    mocks.fetchConfirmation.mockReturnValueOnce(new Promise((resolve) => (reply = resolve)))
    await finishOwn(alice)
    await press('Cancel')
    reply({ ...ONLY, confirmed_until: '2027-01-01T00:00:00.000Z' })
    await settle()
    expect(answered).toHaveBeenCalledExactlyOnceWith(null)
  })
})

describe('when this browser was confirmed for something else', () => {
  const WAYS = { passkey: true, password: true, providers: [google] }
  const OFFER = "You have confirmed it's you in another tab. Go on with what you started here?"
  const buttons = () => [...root.querySelectorAll('button')].map((b) => b.textContent)

  const askOffered = async (ways: object = WAYS) => {
    const confirmed = new Set(['new'])
    const answered = await ask(ways, confirmed)
    const id = ownId()
    await storeElsewhere(alice)
    expect(alertText()).toBe(OFFER)
    mocks.fetchConfirmation.mockClear()
    return { answered, confirmed, id }
  }

  it('does not go on by itself, but offers to, in the place of the ways', async () => {
    const { answered } = await askOffered()
    expect(buttons()).toEqual(['Go on', 'Cancel'])
    expect(button('Go on').className).toBe('btn-primary')
    expect(root.querySelector('a, input')).toBeNull()
    expect(root.querySelector(`#${dialog()?.getAttribute('aria-describedby')}`)?.textContent).toBe(OFFER)
    await storeElsewhere(alice, new FocusEvent('focus'))
    await storeElsewhere(alice, new Event('visibilitychange'))
    expect(answered).not.toHaveBeenCalled()
  })

  it.each([
    ['is there already as it opens', undefined],
    ['was signed out and in again', {}],
  ])('does not go on by itself with a session that %s', async (_label, before) => {
    if (before) {
      const answered = await ask(WAYS, new Set(['new']))
      await storeElsewhere(before)
      await storeElsewhere(alice)
      expect(answered).not.toHaveBeenCalled()
    } else {
      mocks.storedAuth.mockReturnValue(alice)
      expect(await ask(WAYS, new Set(['new']))).not.toHaveBeenCalled()
    }
    expect(alertText()).toBe(OFFER)
  })

  it('does not go on by itself after the sign-in of another prompt', async () => {
    const answered = await ask(WAYS, new Set(['new']))
    await storeElsewhere({ ...alice, confirmed_for: 'another' })
    expect(alertText()).toBe(OFFER)
    expect(answered).not.toHaveBeenCalled()
  })

  it('does not take the focus, so that a key meant for something else goes on with nothing', async () => {
    const confirmed = new Set(['new'])
    const answered = await ask(WAYS, confirmed)
    expect(document.activeElement).toBe(field())
    await storeElsewhere(alice)
    expect(document.activeElement).toBe(dialog())
    confirmed.clear()
    await press('Go on')
    confirmed.add('newer')
    act(() => button('Cancel').focus())
    await storeElsewhere({ ...alice, token: 'newer' })
    expect(alertText()).toBe(OFFER)
    expect(document.activeElement).toBe(button('Cancel'))
    expect(answered).not.toHaveBeenCalled()
  })

  it('offers it also while the ways are not known', async () => {
    mocks.fetchConfirmation.mockReturnValueOnce(new Promise(() => {}))
    act(() => void askToConfirm('alice', REFUSAL))
    await settle()
    mocks.fetchConfirmation.mockResolvedValue({ ...WAYS, confirmed_until: '2027-01-01T00:00:00.000Z' })
    await storeElsewhere(alice)
    expect(buttons()).toEqual(['Go on', 'Cancel'])
    expect(document.activeElement).toBe(dialog())
  })

  it('goes on once, however often it is pressed, with what is stored by then', async () => {
    const { answered, confirmed } = await askOffered()
    confirmed.add('newer')
    mocks.storedAuth.mockReturnValue({ ...alice, token: 'newer' })
    act(() => {
      button('Go on').click()
      button('Go on').click()
    })
    await settle()
    expect(mocks.fetchConfirmation).toHaveBeenCalledExactlyOnceWith('newer')
    expect(answered).toHaveBeenCalledExactlyOnceWith({ ...alice, token: 'newer' })
    expect(dialog()).toBeNull()
  })

  it.each([
    ['was renewed', { token: 'renewed', user: 'alice' }],
    ['ran out', alice],
  ])('brings the ways back when the session %s', async (_label, saved) => {
    const { answered, confirmed } = await askOffered()
    confirmed.clear()
    mocks.storedAuth.mockReturnValue(saved)
    await press('Go on')
    expect(answered).not.toHaveBeenCalled()
    expect(buttons()).toEqual(['Confirm', 'Use a passkey', WAIT, 'Cancel'])
    expect(link('Google')).toBeDefined()
    expect(document.activeElement).toBe(field())
  })

  it.each([
    ['another account signed in', { token: 'new', user: 'bob' }],
    ['it was signed out', {}],
  ])('brings back what is left of the ways when %s', async (_label, saved) => {
    const { answered } = await askOffered({ ...WAYS, passkey: false, password: false })
    await storeElsewhere(saved)
    await press('Go on')
    expect(answered).not.toHaveBeenCalled()
    expect(alertText()).toBe(REFUSAL)
    expect(buttons()).toEqual(['Cancel'])
    expect(document.activeElement).toBe(dialog())
  })

  it('says when the server does not answer, and can be pressed again', async () => {
    const { answered } = await askOffered()
    mocks.fetchConfirmation.mockRejectedValueOnce(new Error('Network Error'))
    act(() => button('Go on').focus())
    await press('Go on')
    expect(root.querySelector('#confirm-dialog-go-on-error')?.textContent).toBe(
      'The server did not answer. Try again.',
    )
    expect(answered).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(button('Go on'))
    await press('Go on')
    expect(answered).toHaveBeenCalledExactlyOnceWith(alice)
  })

  it('brings the ways back when the session was ended elsewhere', async () => {
    const { answered } = await askOffered()
    const ended = new AxiosError('Status 401', 'ERR_BAD_REQUEST', undefined, null, {
      status: 401,
    } as AxiosResponse)
    mocks.fetchConfirmation.mockRejectedValue(ended)
    await press('Go on')
    expect(buttons()).toEqual(['Confirm', 'Use a passkey', WAIT, 'Cancel'])
    expect(alertText()).toBeUndefined()
    mocks.fetchConfirmation.mockClear()
    await storeElsewhere(alice, new FocusEvent('focus'))
    expect(mocks.fetchConfirmation).not.toHaveBeenCalled()
    expect(answered).not.toHaveBeenCalled()
  })

  it('answers null for Cancel, also while the server is asked', async () => {
    const { answered } = await askOffered()
    let reply: (result: object) => void = () => {}
    mocks.fetchConfirmation.mockReturnValueOnce(new Promise((resolve) => (reply = resolve)))
    await press('Go on')
    await press('Cancel')
    reply({ ...WAYS, confirmed_until: '2027-01-01T00:00:00.000Z' })
    await settle()
    expect(answered).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('still goes on by itself after its own sign-in', async () => {
    const { answered, confirmed, id } = await askOffered()
    confirmed.add('newer')
    const own = { ...alice, confirmed_for: id, token: 'newer' }
    await storeElsewhere(own)
    expect(answered).toHaveBeenCalledExactlyOnceWith(own)
  })

  it('waits for the password that is being checked, and is offered when that is not right', async () => {
    const answered = await ask(WAYS, new Set(['new']))
    let reply: (result: object) => void = () => {}
    mocks.requestPasswordSession.mockReturnValue(new Promise((resolve) => (reply = resolve)))
    type('wrong')
    await press('Confirm')
    await storeElsewhere(alice)
    expect(buttons()).toEqual(['Checking…', 'Use a passkey', WAIT, 'Cancel'])
    reply({ error: 'unauthorized', status: 401 })
    await settle()
    expect(buttons()).toEqual(['Go on', 'Cancel'])
    expect(document.activeElement).toBe(dialog())
    expect(answered).not.toHaveBeenCalled()
    mocks.storedAuth.mockReturnValue({ token: 'renewed', user: 'alice' })
    await press('Go on')
    expect(buttons()).toEqual(['Confirm', 'Use a passkey', WAIT, 'Cancel'])
    expect(alertText()).toBeUndefined()
  })

  it('is not looked for in the app, which has one session for all its pages', async () => {
    mocks.isEmbedded.mockReturnValue(true)
    const answered = await ask(WAYS, new Set(['new']))
    mocks.fetchConfirmation.mockClear()
    await storeElsewhere(alice)
    expect(mocks.fetchConfirmation).not.toHaveBeenCalled()
    expect(answered).not.toHaveBeenCalled()
    expect(buttons()).toEqual(['Confirm', WAIT, 'Cancel'])
    mocks.isEmbedded.mockReturnValue(false)
  })
})

it('answers by itself when another tab confirmed as it opened', async () => {
  mocks.auth.value = alice
  const answered = await ask(undefined, new Set(['new']))
  expect(answered).toHaveBeenCalledExactlyOnceWith(alice)
  expect(dialog()).toBeNull()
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
    ['going to another page', () => route('/goals')],
    [
      'the browser’s Back',
      () => {
        history.replaceState(null, '', '/goals')
        window.dispatchEvent(new PopStateEvent('popstate'))
      },
    ],
  ])('by %s gives no focus back to a field of the page that is left', async (_label, leave) => {
    const leftBehind = document.body.appendChild(document.createElement('input'))
    leftBehind.focus()
    await ask()
    // jsdom does not give the focus back, as a browser does here.
    const closeNatively = vi.spyOn(HTMLDialogElement.prototype, 'close')
    act(leave)
    await settle()
    expect(dialog()).toBeNull()
    expect(closeNatively).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.body)
    leftBehind.remove()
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
    WAIT,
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
  expect([...root.querySelectorAll('button')].map((b) => b.textContent)).toEqual([WAIT, 'Cancel'])
})

it('shows the server’s text when there is no way', async () => {
  await ask({ passkey: false, password: false, providers: [] })
  expect(alertText()).toBe(REFUSAL)
  expect([...root.querySelectorAll('button')].map((b) => b.textContent)).toEqual([WAIT, 'Cancel'])
})

describe('for someone who has none of these ways', () => {
  const WAYS = { passkey: true, password: true, providers: [], recovery_email: true, wait_until: null }
  const FROM = '2027-01-01T10:53:20.000Z'
  const LOCAL = new Date(FROM).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  const STARTED = `You can do this step from ${LOCAL}, for three days. Until then, stay logged in here.`
  const SENT = 'The link is on its way. It works once, within 30 minutes. You can ask for three an hour.'

  const details = () => root.querySelector('details')
  const buttons = () => [...root.querySelectorAll('button')].map((b) => b.textContent)
  const texts = () => [...root.querySelectorAll('details p')].map((p) => p.textContent).filter(Boolean)
  const statusWith = (text: string) =>
    [...root.querySelectorAll<HTMLElement>('details [role=status]')].find((p) => p.textContent === text)
  const errorOf = (way: string) => root.querySelector(`#confirm-dialog-${way}-error`)?.textContent
  const refusal = (status: number, error: string) =>
    new AxiosError(`Status ${status}`, 'ERR_BAD_REQUEST', undefined, null, {
      data: { error, success: false },
      status,
    } as AxiosResponse)
  const pending = (request: typeof mocks.startConfirmationWait) => {
    let answer: (result: object) => void = () => {}
    request.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    return async (result: object) => {
      answer(result)
      await settle()
    }
  }

  it('offers a link and the wait, folded away, after the ways', async () => {
    await ask(WAYS)
    expect(details()?.open).toBe(false)
    expect(root.querySelector('summary')?.textContent).toBe("Can't do any of these?")
    expect(texts()).toEqual([
      'We email you a link that lets you sign in. Do this step again in the browser where the link opens, within 30 minutes of signing in.',
      'You can also wait three days. After that, this browser can go on without confirming. We send you a message about it, in case it was not you.',
    ])
    expect(buttons()).toEqual(['Confirm', 'Use a passkey', LINK, WAIT, 'Cancel'])
    expect(document.activeElement).toBe(field())
  })

  it('offers no link when it cannot work, or when nobody knows', async () => {
    await ask({ ...WAYS, recovery_email: false })
    expect(buttons()).not.toContain(LINK)
    await press('Cancel')
    mocks.fetchConfirmation.mockRejectedValueOnce(new Error('404'))
    act(() => void askToConfirm('alice', REFUSAL))
    await settle()
    expect(buttons()).toContain(WAIT)
    expect(buttons()).not.toContain(LINK)
  })

  it('is not there before the ways are known', async () => {
    mocks.fetchConfirmation.mockReturnValueOnce(new Promise(() => {}))
    act(() => void askToConfirm('alice', REFUSAL))
    await settle()
    expect(details()).toBeNull()
  })

  it('is open at once when there is no other way, without taking the focus', async () => {
    await ask({ ...WAYS, passkey: false, password: false })
    expect(details()?.open).toBe(true)
    expect(document.activeElement).toBe(dialog())
  })

  it('is open at once when a wait runs, and says until when', async () => {
    await ask({ ...WAYS, wait_until: FROM })
    expect(details()?.open).toBe(true)
    expect(texts().at(-1)).toBe(STARTED)
    expect(buttons()).toEqual(['Confirm', 'Use a passkey', LINK, 'Cancel'])
    expect(document.activeElement).toBe(field())
  })

  it('starts the wait of the session this browser has stored, not of the older one of this tab', async () => {
    const answered = await ask(WAYS)
    await storeElsewhere({ token: 'renewed', user: 'alice' })
    mocks.startConfirmationWait.mockResolvedValue({ ...WAYS, wait_until: FROM })
    await press(WAIT)
    expect(mocks.startConfirmationWait).toHaveBeenCalledExactlyOnceWith('renewed')
    expect(statusWith(STARTED)).toBeDefined()
    expect(buttons()).toEqual(['Confirm', 'Use a passkey', LINK, 'Cancel'])
    expect(answered).not.toHaveBeenCalled()
  })

  it('starts no wait for another account that this browser has stored by then', async () => {
    await ask(WAYS)
    mocks.storedAuth.mockReturnValue({ token: 'bobs', user: 'bob' })
    mocks.startConfirmationWait.mockRejectedValue(refusal(401, 'Unauthorized'))
    await press(WAIT)
    expect(mocks.startConfirmationWait).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('asks for the link with the account of the page', async () => {
    await ask(WAYS)
    mocks.requestAccountRecovery.mockResolvedValue({ success: true })
    await press(LINK)
    expect(mocks.requestAccountRecovery).toHaveBeenCalledExactlyOnceWith('alice')
    expect(statusWith(SENT)).toBeDefined()
    expect(buttons()).toEqual(['Confirm', 'Use a passkey', WAIT, 'Cancel'])
    expect(mocks.startConfirmationWait).not.toHaveBeenCalled()
  })

  it('offers only the link while the browser holds another account', async () => {
    await ask(WAYS)
    await storeElsewhere({ token: 'bobs', user: 'bob' })
    expect(buttons()).toEqual(['Confirm', 'Use a passkey', LINK, 'Cancel'])
    await press('Cancel')
    await ask({ ...WAYS, wait_until: FROM })
    expect(details()?.textContent).not.toContain(LOCAL)
  })

  it('says that a session can go on now when it was confirmed in the meantime', async () => {
    await ask(WAYS)
    mocks.startConfirmationWait.mockResolvedValue({ ...WAYS, confirmed_until: FROM })
    await press(WAIT)
    expect(statusWith('You can do this step now. Cancel, and start it again.')).toBeDefined()
  })

  it.each([
    ['no answer', new AxiosError('Network Error', 'ERR_NETWORK'), 'The server did not answer. Try again.'],
    [
      'too many starts',
      refusal(429, 'This was started too often in the last hour. Try again later.'),
      'This was started too often in the last hour. Try again later.',
    ],
    ['an ended session', refusal(401, 'Unauthorized'), 'You are no longer logged in here. Log in again.'],
  ])(
    'says under the button, and shows, what went wrong with %s, and can be pressed again',
    async (_label, error, text) => {
      await ask(WAYS)
      mocks.startConfirmationWait.mockRejectedValueOnce(error)
      const scrolledTo: string[] = []
      HTMLElement.prototype.scrollIntoView = function scrollIntoView() {
        scrolledTo.push(this.id)
      }
      act(() => button(WAIT).focus())
      await press(WAIT)
      expect(errorOf('wait')).toBe(text)
      expect(scrolledTo).toEqual(['confirm-dialog-wait-error'])
      expect(errorOf('email')).toBeUndefined()
      expect(document.activeElement).toBe(button(WAIT))

      const answer = pending(mocks.startConfirmationWait)
      await press(WAIT)
      expect(errorOf('wait')).toBeUndefined()
      await answer({ ...WAYS, wait_until: FROM })
      expect(statusWith(STARTED)).toBeDefined()
    },
  )

  it.each([
    [WAIT, 'Starting…', mocks.startConfirmationWait, STARTED],
    [LINK, 'Sending…', mocks.requestAccountRecovery, SENT],
  ])(
    '"%s" sends one request, keeps the focus, and hands it to what came of it',
    async (name, busy, request, text) => {
      await ask(WAYS)
      const answer = pending(request)
      act(() => button(name).focus())
      await press(name)
      expect(button(busy).getAttribute('aria-disabled')).toBe('true')
      expect(document.activeElement).toBe(button(busy))
      await press(busy)
      expect(request).toHaveBeenCalledTimes(1)
      await answer({ ...WAYS, wait_until: FROM })
      expect(document.activeElement).toBe(statusWith(text))
    },
  )

  it('leaves the focus in the password field, with what was typed there', async () => {
    await ask(WAYS)
    const answer = pending(mocks.startConfirmationWait)
    await press(WAIT)
    act(() => field().focus())
    type('sec')
    await answer({ ...WAYS, wait_until: FROM })
    expect(statusWith(STARTED)).toBeDefined()
    expect(document.activeElement).toBe(field())
    expect(field().value).toBe('sec')
  })

  it('has its places for what came of it from the start, empty', async () => {
    await ask(WAYS)
    const places = [...root.querySelectorAll<HTMLElement>('details [role=status]')]
    expect(places.map(({ tabIndex, textContent }) => [tabIndex, textContent])).toEqual([
      [-1, ''],
      [-1, ''],
    ])
  })

  it('has nothing in the password form, so that Enter there confirms', async () => {
    await ask(WAYS)
    expect(details()?.closest('form')).toBeNull()
    expect(field().form?.querySelectorAll('button')).toHaveLength(1)
    expect([button(LINK), button(WAIT)].map((b) => b.type)).toEqual(['button', 'button'])
    mocks.requestPasswordSession.mockResolvedValue({ session: alice })
    type('secret')
    act(() => field().form?.requestSubmit())
    await settle()
    expect(mocks.requestPasswordSession).toHaveBeenCalledTimes(1)
    expect(mocks.requestAccountRecovery).not.toHaveBeenCalled()
    expect(mocks.startConfirmationWait).not.toHaveBeenCalled()
  })

  it('still offers to go on after a sign-in in another tab', async () => {
    const answered = await ask(WAYS, new Set(['new']))
    mocks.requestAccountRecovery.mockResolvedValue({ success: true })
    await press(LINK)
    await storeElsewhere(alice)
    expect(buttons()).toEqual(['Go on', 'Cancel'])
    expect(details()).toBeNull()
    expect(answered).not.toHaveBeenCalled()
  })
})
