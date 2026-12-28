// @vitest-environment jsdom
import type { ApiToken, UpdateApiTokenBody } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiTokenErrorMessage: (_error: unknown, fallback: string) => fallback,
  createApiToken: vi.fn(),
  listApiTokens: vi.fn(),
  revokeApiToken: vi.fn(),
  updateApiToken: vi.fn(),
}))
vi.mock('../state/api', () => ({ apiErrorMessage: (_error: unknown, fallback: string) => fallback }))
vi.mock('../state/api/apiTokens', () => mocks)

import { ApiTokensSettings } from './ApiTokensSettings'

const tokenOf = (id: string, name: string, overrides: Partial<ApiToken> = {}): ApiToken => ({
  created_at: '2026-01-05T12:00:00.000Z',
  expired: false,
  expires_at: null,
  id,
  last_used_at: '2026-12-27T12:00:00.000Z',
  name,
  scopes: null,
  used_scopes: [],
  used_scopes_since: '2026-01-05T12:00:00.000Z',
  ...overrides,
})

const root = document.createElement('div')
const confirm = vi.fn<(question?: string) => boolean>()
let tokens: ApiToken[]
let client: QueryClient

const settle = async () => {
  for (let round = 0; round < 4; round++) await act(async () => void (await vi.advanceTimersByTimeAsync(20)))
}
const find = <T extends HTMLElement>(selector: string, within: ParentNode = root): T => {
  const element = within.querySelector<T>(selector)
  if (!element) throw new Error(`No "${selector}" in: ${root.textContent}`)
  return element
}
const button = (label: string, within: ParentNode = root) => {
  const found = [...within.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label,
  )
  if (!found) throw new Error(`No button "${label}" in: ${root.textContent}`)
  return found
}
const click = async (element: HTMLElement) => {
  act(() => element.click())
  await settle()
}
const enter = async (selector: string, value: string, event = 'input') => {
  act(() => {
    const field = find<HTMLInputElement>(selector)
    field.value = value
    field.dispatchEvent(new Event(event, { bubbles: true }))
  })
  await settle()
}
const refresh = async () => {
  await act(() => client.invalidateQueries())
  await settle()
}
/** Leaves the next save on its way until it is told how it went. */
const holdSave = () => {
  const save = Promise.withResolvers<void>()
  mocks.updateApiToken.mockReturnValueOnce(save.promise)
  return save
}
const row = (name: string) =>
  [...root.querySelectorAll('li')].find((li) => li.querySelector('.api-tokens-name')?.textContent === name)!

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-28T14:00:00Z') })
  vi.stubGlobal('confirm', confirm)
  confirm.mockReturnValue(true)
  document.body.append(root)
  tokens = [tokenOf('a', 'Phone'), tokenOf('b', 'Script')]
  mocks.listApiTokens.mockImplementation(async () => tokens)
  mocks.createApiToken.mockImplementation(async () => ({ token: 'aur_pat_secret' }))
  mocks.updateApiToken.mockImplementation(async (id: string, patch: UpdateApiTokenBody) => {
    tokens = tokens.map((token) => (token.id === id ? ({ ...token, ...patch } as ApiToken) : token))
  })
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(ApiTokensSettings, null)), root))
  await settle()
})

afterEach(() => {
  act(() => render(null, root))
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('creating a token', () => {
  const create = () => button('Create token')

  it('waits until its user has said what it is for', async () => {
    await enter('#new-api-token-name', 'Phone')
    expect(create().disabled).toBe(true)

    await click(find('#new-api-token-source'))
    expect(create().disabled).toBe(true)

    await enter('[aria-label="Data source"]', 'source:owntracks', 'change')
    await click(create())
    expect(mocks.createApiToken.mock.calls.map(([body]) => body)).toEqual([
      { expires_at: null, name: 'Phone', scopes: ['source:owntracks'] },
    ])
    expect(find<HTMLInputElement>('[aria-label="New API token"]').value).toBe('aur_pat_secret')
  })

  it('gives full access when that is chosen', async () => {
    await enter('#new-api-token-name', 'Script')
    await click(find('#new-api-token-full'))
    await click(create())
    expect(mocks.createApiToken.mock.calls.map(([body]) => body)).toEqual([
      { expires_at: null, name: 'Script', scopes: null },
    ])
  })

  it('says so when the chosen day has begun since', async () => {
    await enter('#new-api-token-name', 'Script')
    await click(find('#new-api-token-full'))
    await enter('#new-api-token-expiry', 'date', 'change')
    await enter('#new-api-token-date', '2026-12-29')
    expect(find('#new-api-token-date-help').textContent).toBe('It stops working at the end of that day.')

    vi.setSystemTime(new Date('2026-12-29T00:00:30Z'))
    await click(create())
    expect(mocks.createApiToken).not.toHaveBeenCalled()
    expect(find('#new-api-token-date-help').textContent).toBe(
      'Choose a day from tomorrow to ten years ahead.',
    )
  })
})

describe('changing a token', () => {
  it('asks before its access changes, and sends nothing when the answer is no', async () => {
    await click(button('Edit Phone'))
    await click(find('#api-token-a-source'))
    await enter('[aria-label="Data source"]', 'source:owntracks', 'change')

    confirm.mockReturnValueOnce(false)
    await click(button('Save'))
    expect(confirm).toHaveBeenLastCalledWith(
      'Limit "Phone" to OwnTracks? Anything else using it stops working.',
    )
    expect(mocks.updateApiToken).not.toHaveBeenCalled()

    await click(button('Save'))
    expect(mocks.updateApiToken.mock.calls).toEqual([['a', { scopes: ['source:owntracks'] }]])
    expect(row('Phone').textContent).toContain('Send your location from OwnTracks')
  })

  it('limits it to the source the offer names, once that is confirmed', async () => {
    tokens = [tokenOf('a', 'Phone', { used_scopes: ['source:scrobbles'] })]
    await refresh()

    confirm.mockReturnValueOnce(false)
    await click(button('Limit to scrobbler apps'))
    expect(mocks.updateApiToken).not.toHaveBeenCalled()

    await click(button('Limit to scrobbler apps'))
    expect(mocks.updateApiToken.mock.calls).toEqual([['a', { scopes: ['source:scrobbles'] }]])
  })

  it('leaves alone what was changed elsewhere while the form was open', async () => {
    await click(button('Edit Phone'))
    tokens = [tokenOf('a', 'Phone', { expires_at: '2027-02-01T12:00:00.000Z', scopes: ['source:owntracks'] })]
    await refresh()
    expect(row('Phone').textContent).toContain('Send your location from OwnTracks')

    await enter('#api-token-a-name', 'New phone')
    await click(button('Save'))
    expect(mocks.updateApiToken.mock.calls).toEqual([['a', { name: 'New phone' }]])
  })
})

describe('while a save is on its way', () => {
  const rename = async () => {
    await click(button('Edit Phone'))
    await enter('#api-token-a-name', 'New phone')
    button('Save').focus()
    await click(button('Save'))
  }

  it('the form cannot be closed, as if the change were taken back', async () => {
    const save = holdSave()
    await rename()
    expect(button('Cancel').disabled).toBe(true)
    await click(button('Edit Phone'))
    expect(root.querySelector('#api-token-a-name')).not.toBeNull()

    save.reject(new Error('offline'))
    await settle()
    expect(row('Phone').textContent).toContain('The token could not be changed')
    expect(find<HTMLInputElement>('#api-token-a-name').value).toBe('New phone')
    await click(button('Cancel'))
    expect(root.querySelector('#api-token-a-name')).toBeNull()
  })

  it('the focus goes to Edit when it is done', async () => {
    const save = holdSave()
    await rename()
    save.resolve()
    await settle()
    expect(root.querySelector('#api-token-a-name')).toBeNull()
    expect(document.activeElement).toBe(button('Edit Phone'))
  })

  it('but stays where the user has gone on to', async () => {
    const save = holdSave()
    await rename()
    await click(button('Edit Script'))
    find('#api-token-b-name').focus()
    save.resolve()
    await settle()
    expect(root.querySelector('#api-token-a-name')).toBeNull()
    expect(document.activeElement).toBe(find('#api-token-b-name'))
  })
})
