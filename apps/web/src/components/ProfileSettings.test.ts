// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  fetchMyEmail: vi.fn(async () => ({ email: 'old@example.org', email_enabled: true, verified: true })),
  fetchUserSettings: vi.fn(async () => ({ display_name: 'Alice' })),
  sendEmailVerification: vi.fn(),
  updateMyEmail: vi.fn(async ({ email }: { email: string | null }) => ({ email, verified: false })),
  updateUserSettings: vi.fn(async ({ display_name }: { display_name: string | null }) => ({ display_name })),
}))
const { auth } = vi.hoisted(() => ({ auth: { value: { user: 'alice' } } }))
vi.mock('../state/api', () => api)
vi.mock('../state/auth', () => ({ auth }))

import { ProfileSettings } from './ProfileSettings'

const root = document.createElement('div')
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))

beforeEach(async () => {
  auth.value = { user: 'alice' }
  document.body.append(root)
  act(() => render(h(QueryClientProvider, { client: new QueryClient() }, h(ProfileSettings, null)), root))
  await settle()
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.resetAllMocks()
})

type Answer = Record<string, unknown>

/** Requests that are answered when the test says so, in the order they were sent. */
const answerLater = (update: unknown) => {
  const waiting: { resolve: (answer: Answer) => void; reject: (error: Error) => void }[] = []
  vi.mocked(update as (body: Answer) => Promise<Answer>).mockImplementation(
    () => new Promise((resolve, reject) => waiting.push({ reject, resolve })),
  )
  return waiting
}

const EMAIL = '#email'
const field = (id = EMAIL) => root.querySelector<HTMLInputElement>(id)!
const type = (text: string, id = EMAIL) => {
  field(id).focus()
  field(id).value = text
  act(() => void field(id).dispatchEvent(new Event('input', { bubbles: true })))
}
const leave = (id = EMAIL) => act(() => field(id).blur())
const press = (key: string) =>
  act(() => void field().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key })))

describe('what the email address is for', () => {
  const show = async (answer: () => Promise<unknown>) => {
    api.fetchMyEmail.mockImplementation(answer as typeof api.fetchMyEmail)
    act(() => render(null, root))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    act(() => render(h(QueryClientProvider, { client }, h(ProfileSettings, null)), root))
    await settle()
  }

  it.each([
    [true, 'Once you confirm it'],
    [false, 'This server does not send email yet'],
  ])('is said when the server sends email: %s', async (email_enabled, hint) => {
    await show(async () => ({ email: null, email_enabled, verified: false }))
    expect(root.textContent).toContain(hint)
  })

  it('is left out while that is not known', async () => {
    await show(() => Promise.reject(new Error('Network Error')))
    expect(root.textContent).toContain('Private: only you')
    expect(root.textContent).not.toMatch(/Once you confirm|does not send email/)
  })
})

describe('the email address', () => {
  it('is saved once its field is left, not when the window loses the focus', async () => {
    type('new@example.org')
    act(() => void field().dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    await settle()
    expect(api.updateMyEmail).not.toHaveBeenCalled()
    leave()
    await settle()
    expect(api.updateMyEmail).toHaveBeenCalledExactlyOnceWith({ email: 'new@example.org' })
    expect(root.textContent).toContain('Not verified')
  })

  it('is saved on Enter, once, and the focus stays in the field', async () => {
    const requests = answerLater(api.updateMyEmail)
    type('new@example.org')
    press('g')
    expect(requests).toHaveLength(0)
    press('Enter')
    expect(document.activeElement).toBe(field())
    press('Enter')
    leave()
    requests[0]!.resolve({ email: 'new@example.org', verified: false })
    await settle()
    expect(api.updateMyEmail).toHaveBeenCalledExactlyOnceWith({ email: 'new@example.org' })
  })

  it('can be sent again with Enter after a failure', async () => {
    api.updateMyEmail.mockRejectedValueOnce(new Error('No network'))
    type('new@example.org')
    press('Enter')
    await settle()
    expect(root.textContent).toContain('No network')
    press('Enter')
    await settle()
    expect(api.updateMyEmail).toHaveBeenCalledTimes(2)
    expect(root.textContent).not.toContain('No network')
  })

  it('is not sent when it is not one', async () => {
    type('new')
    leave()
    await settle()
    expect(api.updateMyEmail).not.toHaveBeenCalled()
    expect(root.textContent).toContain('Not a valid email address')
  })

  it('that is not one keeps its error when the save before it ends', async () => {
    const requests = answerLater(api.updateMyEmail)
    type('new@example.org')
    leave()
    type('new')
    leave()
    requests[0]!.resolve({ email: 'new@example.org', verified: false })
    await settle()
    expect(root.textContent).toContain('Not a valid email address')
    expect(root.textContent).not.toContain('Saved')
    expect(field().value).toBe('new')
  })
})

const FIELDS = [
  ['email address', EMAIL, api.updateMyEmail, 'email', 'typo@example.org', 'old@example.org'],
  ['display name', '#display-name', api.updateUserSettings, 'display_name', 'Allice', 'Alice'],
] as const

describe.each(FIELDS)('the %s', (_label, id, update, key, wrong, stored) => {
  const sent = () => vi.mocked(update).mock.calls.map(([body]) => (body as Answer)[key])

  it.each([
    ['is not sent when it is the stored one', stored, []],
    ['is sent as null when its field is emptied', '', [null]],
    ['is sent without the spaces around it', `  ${wrong} `, [wrong]],
  ])('%s', async (_case, typed, expected) => {
    type(typed, id)
    leave(id)
    await settle()
    expect(sent()).toEqual(expected)
  })

  it('that waits is not sent once the account has changed', async () => {
    const requests = answerLater(update)
    type(wrong, id)
    leave(id)
    type(`${wrong}x`, id)
    leave(id)
    auth.value = { user: 'bob' }
    requests[0]!.resolve({ [key]: wrong })
    await settle()
    expect(sent()).toEqual([wrong])
    expect(field(id).value).not.toBe(`${wrong}x`)
  })

  it('that waits is not sent for the next account when the one before it is refused, and the error shows', async () => {
    const requests = answerLater(update)
    type(wrong, id)
    leave(id)
    type(`${wrong}x`, id)
    leave(id)
    auth.value = { user: 'bob' }
    requests[0]!.reject(new Error('Refused'))
    await settle()
    expect(sent()).toEqual([wrong])
    expect(root.textContent).toContain('Refused')
    expect(field(id).value).not.toBe(`${wrong}x`)
  })
})

describe.each(FIELDS)('while the %s is being saved', (_label, id, update, key, wrong, stored) => {
  const sent = () => vi.mocked(update).mock.calls.map(([body]) => (body as Answer)[key])

  it('what is typed stays, and is saved when the field is left', async () => {
    const requests = answerLater(update)
    type(wrong, id)
    leave(id)
    type(`${wrong}x`, id)
    requests[0]!.resolve({ [key]: wrong })
    await settle()
    expect(field(id).value).toBe(`${wrong}x`)
    leave(id)
    expect(sent()).toEqual([wrong, `${wrong}x`])
  })

  it('putting the stored one back sends it afterwards', async () => {
    const requests = answerLater(update)
    type(wrong, id)
    leave(id)
    type(stored, id)
    leave(id)
    expect(sent()).toEqual([wrong])
    requests[0]!.resolve({ [key]: wrong })
    await settle()
    expect(sent()).toEqual([wrong, stored])
    expect(root.textContent).toContain('Saving')
    type(stored, id)
    leave(id)
    requests[1]!.resolve({ [key]: stored })
    await settle()
    expect(sent()).toEqual([wrong, stored])
    expect(field(id).value).toBe(stored)
    expect(root.textContent).toContain('Saved')
  })

  it('a newer one is sent also when the one before is refused', async () => {
    const requests = answerLater(update)
    type(wrong, id)
    leave(id)
    type(`${wrong}x`, id)
    leave(id)
    requests[0]!.reject(new Error('Refused'))
    await settle()
    requests[1]!.resolve({ [key]: `${wrong}x` })
    await settle()
    expect(sent()).toEqual([wrong, `${wrong}x`])
    expect(root.textContent).not.toContain('Refused')
  })
})
