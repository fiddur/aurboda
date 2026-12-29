// @vitest-environment jsdom
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Asked = { id: string; method: string; provider_id?: string; login_hint?: string }

/** The app around the page: what it holds, and what the page asked it. */
const app = vi.hoisted(() => {
  window.history.replaceState(null, '', '/settings?embed=1')
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  const state = {
    asked: [] as Asked[],
    held: { is_admin: false, token: 'old', user: 'alice' },
    listeners: new Set<(event: { data: unknown }) => void>(),
  }
  window.AurbodaNative = { getAuth: () => JSON.stringify(state.held) }
  return state
})

import { handBackAuthToNative, NATIVE_AUTH_EVENT, readNativeAuth } from '../../embed'
import { auth } from '../../state/auth'
import { CONFIRM_CANCELLED_MESSAGE, createConfirmRetry, markSessionUser } from '../../state/confirm'
import { askToConfirm, ConfirmDialog } from './index'

const google = { display_name: 'Google', id: 'google', login_hint: 'alice@example.org' }
const WAYS = { passkey: true, password: true, providers: [google], recovery_email: false }
const WAITING = 'Finish in the browser. This page goes on by itself.'
const GOOGLE = 'Continue with Google (opens in the browser)'
const WAIT = 'Start the wait'
const LINK = 'Email me a link'
const WAIT_UNTIL = '2027-01-01T10:53:20.000Z'

/** What the account has to sign in with, and the tokens the server takes as confirmed. */
let ways: Partial<typeof WAYS> = WAYS
const confirmed = new Set<string>()
const deleted: string[] = []
/** The tokens a wait was started for, and the accounts a link was asked for. */
const waits: string[] = []
const linksFor: string[] = []

const serverAnswer = (config: InternalAxiosRequestConfig): { data: unknown; status: number } => {
  const token = String(config.headers.get('Authorization')).replace('Bearer ', '')
  if (config.url?.endsWith('/auth/confirmation')) {
    return { data: { ...ways, confirmed_until: confirmed.has(token) ? '2027-01-01' : null }, status: 200 }
  }
  if (config.url?.endsWith('/auth/confirmation/wait')) {
    waits.push(token)
    return { data: { ...ways, confirmed_until: null, wait_until: WAIT_UNTIL }, status: 200 }
  }
  if (config.url?.endsWith('/account/recovery/request')) {
    linksFor.push(JSON.parse(String(config.data)).identifier)
    return { data: { success: true }, status: 200 }
  }
  if (config.url?.endsWith('/login')) {
    if (JSON.parse(String(config.data)).password !== 'secret') return { data: {}, status: 401 }
    confirmed.add('by-password')
    return { data: { is_admin: false, token: 'by-password' }, status: 200 }
  }
  if (!confirmed.has(token)) {
    return { data: { code: 'confirm_required', error: 'Log out, log in again.' }, status: 403 }
  }
  deleted.push(token)
  return { data: {}, status: 200 }
}

/** The page's requests go the way index.tsx sends them. */
const client = axios.create()
const confirmRetry = createConfirmRetry({
  ask: askToConfirm,
  current: () => auth.value,
  embedded: () => true,
  handBackToApp: handBackAuthToNative,
  resend: (config) => client.request(config),
  store: (state) => {
    auth.value = state
  },
  stored: () => readNativeAuth() ?? {},
})
client.interceptors.request.use(markSessionUser(() => auth.value))
client.interceptors.response.use(undefined, (error) => confirmRetry(error) ?? Promise.reject(error))

const root = document.createElement('div')
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))
const dialog = () => root.querySelector('dialog')
const buttons = () => [...root.querySelectorAll('button')].map((b) => b.textContent)
const status = () => root.querySelector('[role=status]')?.textContent
const errorOf = (way: string) => root.querySelector(`#confirm-dialog-${way}-error`)?.textContent
const press = async (text: string) => {
  act(() => [...root.querySelectorAll('button')].find((b) => b.textContent === text)?.click())
  await settle()
}
const typePassword = (text: string) => {
  root.querySelector<HTMLInputElement>('#confirm-dialog-password')!.value = text
}

const lastAsked = () => app.asked.at(-1)!
const reply = async (id: string, answer: object) => {
  act(() => {
    for (const listener of app.listeners) listener({ data: JSON.stringify({ id, ...answer }) })
  })
  await settle()
}
/** The app's answer when it signed in again as the account it holds. */
const holding = (token: string) => ({ token, username: app.held.user })
const fail = (code: string, more: object = {}) => ({ error: { code, message: `The app: ${code}`, ...more } })
/** The app signed in again, whoever asked it to, and tells the page. */
const appHolds = async (token: string) => {
  confirmed.add(token)
  app.held = { ...app.held, token }
  act(() => void window.dispatchEvent(new Event(NATIVE_AUTH_EVENT)))
  await settle()
}

/** Presses "Delete": the server refuses, and the prompt opens and asks for the ways. */
const pressDelete = async () => {
  const outcome = vi.fn()
  client.post('/delete', {}, { headers: { Authorization: `Bearer ${auth.value.token}` } }).then(
    () => outcome('deleted'),
    (error: AxiosError<{ error: string }>) => outcome(error.response?.data.error),
  )
  await settle()
  await settle()
  return outcome
}

const answerAsServer = async (config: InternalAxiosRequestConfig) => {
  const response = { ...serverAnswer(config), config, headers: {}, statusText: '' }
  if (response.status < 400) return response
  throw new AxiosError(`Status ${response.status}`, 'ERR_BAD_REQUEST', config, null, response)
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function close() {
    this.open = false
    setTimeout(() => this.dispatchEvent(new Event('close')))
  }
  axios.defaults.adapter = answerAsServer
  client.defaults.adapter = answerAsServer
  window.AurbodaConfirm = {
    addEventListener: (_type, listener) => void app.listeners.add(listener),
    postMessage: (message) => void app.asked.push(JSON.parse(message)),
    removeEventListener: (_type, listener) => void app.listeners.delete(listener),
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  app.held = { is_admin: false, token: 'old', user: 'alice' }
  ways = WAYS
  auth.value = { ...app.held }
  document.body.append(root)
  act(() => render(h(LocationProvider, null, h(ConfirmDialog, null)), root))
})
afterEach(async () => {
  if (dialog()) await press('Cancel')
  render(null, root)
  root.remove()
  app.asked = []
  app.listeners.clear()
  confirmed.clear()
  deleted.length = 0
  waits.length = 0
  linksFor.length = 0
  vi.restoreAllMocks()
})

it('offers every way, with buttons, since a link would leave the page', async () => {
  await pressDelete()
  expect(buttons()).toEqual(['Confirm', 'Use a passkey', GOOGLE, WAIT, 'Cancel'])
  expect(root.querySelector('a')).toBeNull()
  expect(status()).toBe('')
  expect(app.asked).toEqual([])
})

it('offers only the password in an app that cannot sign in for a page', async () => {
  delete window.AurbodaConfirm
  await pressDelete()
  expect(buttons()).toEqual(['Confirm', WAIT, 'Cancel'])
})

describe('while the app holds another account than the page', () => {
  it('offers only the password, since the app would sign in to its own', async () => {
    app.held = { is_admin: false, token: 'bobs', user: 'bob' }
    const outcome = await pressDelete()
    expect(buttons()).toEqual(['Confirm', 'Cancel'])
    typePassword('secret')
    await press('Confirm')
    expect(outcome).toHaveBeenCalledExactlyOnceWith('deleted')
    expect(deleted).toEqual(['by-password'])
  })

  it.each([
    ['passkey', 'Use a passkey'],
    ['provider', GOOGLE],
  ])('sends nothing with the session of that account, after a %s', async (way, name) => {
    const outcome = await pressDelete()
    await press(name)
    app.held = { is_admin: false, token: 'bobs', user: 'bob' }
    confirmed.add('bobs')
    await reply(lastAsked().id, holding('bobs'))
    expect(outcome).not.toHaveBeenCalled()
    expect(deleted).toEqual([])
    expect(auth.value).toMatchObject({ token: 'old', user: 'alice' })
    expect(errorOf(way)).toBe('That belongs to the account bob. Use one that belongs to alice.')
  })
})

describe('the keyboard, when a provider is the only way', () => {
  const button = () => [...root.querySelectorAll('button')].find((b) => b.textContent === GOOGLE)!
  const enter = (repeat: boolean) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', repeat })
    button().dispatchEvent(event)
    return event
  }

  it('starts at its button, which an Enter that is still held down does not press', async () => {
    ways = { passkey: false, password: false, providers: [google] }
    await pressDelete()
    expect(document.activeElement).toBe(button())
    expect(enter(true).defaultPrevented).toBe(true)
    expect(enter(false).defaultPrevented).toBe(false)
  })
})

describe('a passkey', () => {
  it('goes on with the session the app answers with', async () => {
    const outcome = await pressDelete()
    await press('Use a passkey')
    expect(app.asked).toEqual([{ id: lastAsked().id, method: 'passkey' }])
    expect(deleted).toEqual([])
    confirmed.add('new')
    await reply(lastAsked().id, holding('new'))
    expect(outcome).toHaveBeenCalledExactlyOnceWith('deleted')
    expect(deleted).toEqual(['new'])
    expect(auth.value).toEqual({ is_admin: false, token: 'new', user: 'alice' })
    expect(dialog()).toBeNull()
  })

  it('is asked for once, and leaves the password alone meanwhile', async () => {
    await pressDelete()
    await press('Use a passkey')
    await press('Use a passkey')
    typePassword('secret')
    await press('Confirm')
    expect(app.asked).toHaveLength(1)
    expect(dialog()?.open).toBe(true)
    await reply(lastAsked().id, fail('cancelled'))
    await press('Use a passkey')
    expect(app.asked).toHaveLength(2)
  })
})

describe.each([
  ['passkey', 'Use a passkey'],
  ['provider', GOOGLE],
])('what went wrong with a %s', (way, name) => {
  it.each([
    ['cancelled', {}, 'The passkey was not used. Try again, or pick another way.'],
    ['not_linked', {}, 'That sign-in is not linked to your account. Try again with the one you linked.'],
    ['other_account', { username: 'bob' }, 'That belongs to the account bob. Use one that belongs to alice.'],
    ['other_account', {}, 'That belongs to another account. Use one that belongs to alice.'],
    ['no_answer', {}, 'The server did not answer. Try again.'],
    ['unsupported', {}, 'The app: unsupported'],
    ['failed', {}, 'The app: failed'],
    ['replaced', {}, undefined],
  ])('is said beside it, for %s %o', async (code, more, text) => {
    const outcome = await pressDelete()
    await press(name)
    await reply(lastAsked().id, fail(code, more))
    expect(errorOf(way)).toBe(text)
    expect(root.querySelectorAll('[role=alert]')).toHaveLength(text ? 1 : 0)
    expect(status()).toBe('')
    expect(dialog()?.open).toBe(true)
    expect(outcome).not.toHaveBeenCalled()

    await press(name)
    expect(errorOf(way)).toBeUndefined()
    expect(app.asked).toHaveLength(2)
  })
})

describe('a provider', () => {
  it('says where to finish, and goes on with the session the app answers with', async () => {
    const outcome = await pressDelete()
    await press(GOOGLE)
    expect(app.asked).toEqual([
      { id: lastAsked().id, login_hint: 'alice@example.org', method: 'provider', provider_id: 'google' },
    ])
    expect(status()).toBe(WAITING)
    expect(root.textContent).not.toContain('Continue in this tab')
    confirmed.add('new')
    await reply(lastAsked().id, holding('new'))
    expect(outcome).toHaveBeenCalledExactlyOnceWith('deleted')
    expect(deleted).toEqual(['new'])
  })

  it('starts over when it is pressed again, and hears only the answer to that', async () => {
    const outcome = await pressDelete()
    await press(GOOGLE)
    const first = lastAsked().id
    await press(GOOGLE)
    expect(lastAsked().id).not.toBe(first)
    await reply(first, fail('replaced'))
    expect(status()).toBe(WAITING)
    expect(root.querySelector('[role=alert]')).toBeNull()

    await press(GOOGLE)
    confirmed.add('early')
    await reply(app.asked[1].id, holding('early'))
    expect(deleted).toEqual([])
    expect(dialog()?.open).toBe(true)

    confirmed.add('new')
    await reply(lastAsked().id, holding('new'))
    expect(outcome).toHaveBeenCalledExactlyOnceWith('deleted')
    expect(deleted).toEqual(['new'])
  })

  it('is left when a passkey is asked for', async () => {
    await pressDelete()
    await press(GOOGLE)
    const provider = lastAsked().id
    await press('Use a passkey')
    expect(status()).toBe('')
    confirmed.add('late')
    await reply(provider, holding('late'))
    expect(deleted).toEqual([])
    await reply(lastAsked().id, fail('cancelled'))
    expect(errorOf('passkey')).toBeDefined()
    expect(errorOf('provider')).toBeUndefined()
  })

  it('takes the place of a passkey the app never answered for', async () => {
    await pressDelete()
    await press('Use a passkey')
    const passkey = lastAsked().id
    await press(GOOGLE)
    await reply(passkey, fail('replaced'))
    expect(status()).toBe(WAITING)
    await press('Use a passkey')
    expect(app.asked.map(({ method }) => method)).toEqual(['passkey', 'provider', 'passkey'])
  })

  it('still counts after a password that was not right, and the right one goes on without it', async () => {
    const outcome = await pressDelete()
    await press(GOOGLE)
    typePassword('wrong')
    await press('Confirm')
    expect(errorOf('password')).toBe('That password is not right. Try again.')
    expect(status()).toBe(WAITING)
    typePassword('secret')
    await press('Confirm')
    expect(outcome).toHaveBeenCalledExactlyOnceWith('deleted')
    await reply(lastAsked().id, holding('late'))
    expect(deleted).toEqual(['by-password'])
    expect(auth.value.token).toBe('by-password')
  })
})

describe('a session that comes to the page in another way', () => {
  it.each([
    ['nothing was asked of the app', async () => {}],
    ['the app was asked for a provider', () => press(GOOGLE)],
    ['the app was asked for a passkey', () => press('Use a passkey')],
  ])('answers no open prompt, when %s', async (_label, before) => {
    const outcome = await pressDelete()
    await before()
    await appHolds('for-something-else')
    expect(auth.value.token).toBe('for-something-else')
    await reply('another-request', holding('for-something-else'))
    act(() => void window.dispatchEvent(new Event('focus')))
    await settle()
    expect(outcome).not.toHaveBeenCalled()
    expect(deleted).toEqual([])
    expect(buttons()).toEqual(['Confirm', 'Use a passkey', GOOGLE, WAIT, 'Cancel'])

    await press('Cancel')
    expect(outcome).toHaveBeenCalledExactlyOnceWith(CONFIRM_CANCELLED_MESSAGE)
    expect(deleted).toEqual([])
  })

  it('answers no prompt either that opens just then', async () => {
    confirmed.add('new')
    auth.value = { ...app.held, token: 'new' }
    const answered = vi.fn()
    act(() => void askToConfirm('alice', 'Log out, log in again.').then(answered))
    await settle()
    expect(answered).not.toHaveBeenCalled()
    expect(dialog()?.open).toBe(true)
  })
})

it('hears nothing any more once it was cancelled, also in the next prompt', async () => {
  const outcome = await pressDelete()
  await press(GOOGLE)
  const { id } = lastAsked()
  await press('Cancel')
  expect(outcome).toHaveBeenCalledExactlyOnceWith(CONFIRM_CANCELLED_MESSAGE)
  const next = await pressDelete()
  confirmed.add('late')
  await reply(id, holding('late'))
  expect(deleted).toEqual([])
  expect(next).not.toHaveBeenCalled()
  expect(dialog()?.open).toBe(true)
})

describe('for someone who has none of these ways', () => {
  const otherWays = () => root.querySelector('details')

  it('starts the wait of the session the app holds, not of the older one of the page', async () => {
    const outcome = await pressDelete()
    app.held = { ...app.held, token: 'renewed' }
    expect(otherWays()?.textContent).toContain('After that, this app can go on without confirming.')
    await press(WAIT)
    expect(waits).toEqual(['renewed'])
    const from = new Date(WAIT_UNTIL).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    expect(otherWays()?.textContent).toContain(`You can do this step from ${from}, for three days.`)
    expect(buttons()).toEqual(['Confirm', 'Use a passkey', GOOGLE, 'Cancel'])
    expect(app.asked).toEqual([])
    expect(outcome).not.toHaveBeenCalled()
  })

  it('is open at once in an app that cannot ask for the only way', async () => {
    delete window.AurbodaConfirm
    ways = { passkey: true, password: false, providers: [] }
    await pressDelete()
    expect(otherWays()?.open).toBe(true)
    expect(buttons()).toEqual([WAIT, 'Cancel'])
  })

  it('offers only the link while the app holds another account, for the account of the page', async () => {
    app.held = { is_admin: false, token: 'bobs', user: 'bob' }
    ways = { ...WAYS, recovery_email: true }
    await pressDelete()
    expect(buttons()).toEqual(['Confirm', LINK, 'Cancel'])
    await press(LINK)
    expect(linksFor).toEqual(['alice'])
    expect(waits).toEqual([])
  })
})
