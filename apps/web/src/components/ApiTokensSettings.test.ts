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
  const answer = Promise.withResolvers<ApiToken>()
  mocks.updateApiToken.mockReturnValueOnce(answer.promise)
  return {
    fail: () => {
      answer.reject(new Error('offline'))
      return settle()
    },
    finish: () => {
      const [id, patch] = mocks.updateApiToken.mock.lastCall! as [string, UpdateApiTokenBody]
      tokens = tokens.map((token) => (token.id === id ? ({ ...token, ...patch } as ApiToken) : token))
      answer.resolve(tokens.find((token) => token.id === id)!)
      return settle()
    },
  }
}
/** jsdom lays nothing out: every element is at 0, which is not in view. */
const scrollTo = (element: Element, top: number) =>
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 360, 200))
const listReads = () => mocks.listApiTokens.mock.calls.length
const row = (name: string) =>
  [...root.querySelectorAll('li')].find((li) => li.querySelector('.api-tokens-name')?.textContent === name)!

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-28T14:00:00Z') })
  vi.stubGlobal('confirm', confirm)
  confirm.mockReturnValue(true)
  document.body.append(root)
  tokens = [tokenOf('a', 'Phone', { used_scopes: ['source:owntracks'] }), tokenOf('b', 'Script')]
  mocks.listApiTokens.mockImplementation(async () => tokens)
  mocks.createApiToken.mockImplementation(async () => ({ token: 'aur_pat_secret' }))
  mocks.updateApiToken.mockImplementation(async (id: string, patch: UpdateApiTokenBody) => {
    tokens = tokens.map((token) => (token.id === id ? ({ ...token, ...patch } as ApiToken) : token))
    return tokens.find((token) => token.id === id)
  })
  mocks.revokeApiToken.mockImplementation(async (id: string) => {
    tokens = tokens.filter((token) => token.id !== id)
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

  it('reads the list again after', async () => {
    const reads = listReads()
    await enter('#new-api-token-name', 'Script')
    await click(find('#new-api-token-full'))
    await click(create())
    expect(listReads()).toBe(reads + 1)
    expect(find<HTMLInputElement>('#new-api-token-name').value).toBe('')
  })

  it('keeps what is typed for the next one meanwhile', async () => {
    const answer = Promise.withResolvers<{ token: string }>()
    mocks.createApiToken.mockReturnValueOnce(answer.promise)
    await enter('#new-api-token-name', 'Script')
    await click(find('#new-api-token-full'))
    await click(create())
    await enter('#new-api-token-name', 'Next')
    answer.resolve({ token: 'aur_pat_secret' })
    await settle()
    expect(find<HTMLInputElement>('[aria-label="New API token"]').value).toBe('aur_pat_secret')
    expect(find<HTMLInputElement>('#new-api-token-name').value).toBe('Next')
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

  it('asks nothing when its access stays as it is, and reads the list again after', async () => {
    tokens = [tokenOf('a', 'Phone', { scopes: ['source:owntracks'] })]
    await refresh()
    const reads = listReads()
    await click(button('Edit Phone'))
    await enter('#api-token-a-name', 'New phone')
    await click(button('Save'))
    expect(mocks.updateApiToken.mock.calls).toEqual([['a', { name: 'New phone' }]])
    expect(confirm).not.toHaveBeenCalled()
    expect(listReads()).toBe(reads + 1)
  })

  it('asks by what its access is now, not by what it was when the form opened', async () => {
    await click(button('Edit Phone'))
    tokens = [tokenOf('a', 'Phone', { scopes: ['source:owntracks'] })]
    await refresh()
    await click(find('#api-token-a-source'))
    await enter('[aria-label="Data source"]', 'source:owntracks', 'change')
    await click(button('Save'))
    expect(mocks.updateApiToken.mock.calls).toEqual([['a', { scopes: ['source:owntracks'] }]])
    expect(confirm).not.toHaveBeenCalled()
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

describe('changing its expiry', () => {
  it('says so when the chosen day has begun since', async () => {
    await click(button('Edit Phone'))
    await enter('#api-token-a-expiry', 'date', 'change')
    await enter('#api-token-a-date', '2026-12-29')
    vi.setSystemTime(new Date('2026-12-29T00:00:30Z'))
    await click(button('Save'))
    expect(mocks.updateApiToken).not.toHaveBeenCalled()
    expect(find('#api-token-a-date-help').textContent).toBe('Choose a day from tomorrow to ten years ahead.')
  })
})

describe('revoking a token', () => {
  it('asks first, and reads the list again after', async () => {
    const reads = listReads()
    confirm.mockReturnValueOnce(false)
    await click(button('Revoke Phone'))
    expect(confirm).toHaveBeenLastCalledWith('Revoke "Phone"? Anything using it stops working.')
    expect(mocks.revokeApiToken).not.toHaveBeenCalled()

    await click(button('Revoke Phone'))
    expect(mocks.revokeApiToken.mock.calls).toEqual([['a']])
    expect(listReads()).toBe(reads + 1)
    expect(row('Phone')).toBeUndefined()
  })
})

describe('when the list cannot be read again after a change', () => {
  beforeEach(() => mocks.listApiTokens.mockRejectedValue(new Error('offline')))

  it('a token says what it may do now, and its form does too', async () => {
    await click(button('Limit to OwnTracks'))
    expect(row('Phone').textContent).toContain('Send your location from OwnTracks')
    expect(row('Script').textContent).toContain('Read and change all your data')
    await click(button('Edit Phone'))
    expect(find<HTMLInputElement>('#api-token-a-source').checked).toBe(true)
  })

  it('a revoked token is gone', async () => {
    await click(button('Revoke Phone'))
    expect(row('Phone')).toBeUndefined()
    expect(row('Script')).toBeDefined()
  })
})

describe('while the list is read again', () => {
  beforeEach(() => mocks.listApiTokens.mockReturnValue(new Promise(() => {})))

  it('a new token is shown', async () => {
    await enter('#new-api-token-name', 'Script')
    await click(find('#new-api-token-full'))
    await click(button('Create token'))
    expect(find<HTMLInputElement>('[aria-label="New API token"]').value).toBe('aur_pat_secret')
  })

  it('what failed is told', async () => {
    mocks.updateApiToken.mockRejectedValueOnce(new Error('offline'))
    await click(button('Limit to OwnTracks'))
    expect(row('Phone').textContent).toContain('The token could not be changed')
    mocks.revokeApiToken.mockRejectedValueOnce(new Error('offline'))
    await click(button('Revoke Script'))
    expect(row('Script').textContent).toContain('The token could not be revoked')
  })
})

describe('while a save is on its way', () => {
  const rename = async () => {
    await click(button('Edit Phone'))
    await enter('#api-token-a-name', 'New phone')
    button('Save').focus()
    await click(button('Save'))
  }

  it('the form cannot be closed, as if the change were taken back, or sent again', async () => {
    const save = holdSave()
    await rename()
    expect(button('Cancel').disabled).toBe(true)
    expect(button('Saving…').disabled).toBe(true)
    expect(find('#api-token-a-name').matches(':disabled')).toBe(true)
    expect(button('Revoke Phone').disabled).toBe(true)
    await click(button('Edit Phone'))
    expect(root.querySelector('#api-token-a-name')).not.toBeNull()

    await save.fail()
    expect(row('Phone').textContent).toContain('The token could not be changed')
    expect(find<HTMLInputElement>('#api-token-a-name').value).toBe('New phone')
    expect(find('#api-token-a-name').matches(':disabled')).toBe(false)
    await click(button('Cancel'))
    expect(root.querySelector('#api-token-a-name')).toBeNull()
    expect(row('Phone').textContent).not.toContain('The token could not be changed')
  })

  it.each([
    ['kept its focus', () => button('Saving…')],
    // As in Chromium. jsdom does not take the focus from what is disabled, so it leaves another button instead.
    ['lost it when it was disabled', () => document.body],
  ])('the focus goes to Edit when it is done, and Save %s', async (_name, focused) => {
    const save = holdSave()
    await rename()
    if (focused() === document.body) {
      button('Edit Script').focus()
      button('Edit Script').blur()
    }
    expect(document.activeElement).toBe(focused())
    await save.finish()
    expect(root.querySelector('#api-token-a-name')).toBeNull()
    expect(document.activeElement).toBe(button('Edit New phone'))
  })

  it('the focus stays where the user has gone on to', async () => {
    const save = holdSave()
    await rename()
    await click(button('Edit Script'))
    find('#api-token-b-name').focus()
    await save.finish()
    expect(root.querySelector('#api-token-a-name')).toBeNull()
    expect(document.activeElement).toBe(find('#api-token-b-name'))
  })

  it.each([
    ['above', -5000, true],
    ['below', 5000, true],
    ['in view', 100, false],
  ])('the page stays where it is unless the token is in view: %s', async (_name, top, preventScroll) => {
    const save = holdSave()
    await rename()
    scrollTo(row('Phone'), top)
    const focus = vi.spyOn(button('Edit Phone'), 'focus')
    await save.finish()
    expect(focus.mock.calls).toEqual([[{ preventScroll }]])
  })
})
