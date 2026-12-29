// @vitest-environment jsdom
import type { ApiToken, CreateApiTokenBody, UpdateApiTokenBody } from '@aurboda/api-spec'

import { tokenScopeInfo, writeTokenScopes } from '@aurboda/api-spec'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiTokenErrorMessage: (_error: unknown, fallback: string) => fallback,
  auth: { value: { is_admin: false } },
  createApiToken: vi.fn(),
  getSession: vi.fn(),
  listApiTokens: vi.fn(),
  revokeApiToken: vi.fn(),
  updateApiToken: vi.fn(),
}))
vi.mock('../state/api', () => ({ apiErrorMessage: (_error: unknown, fallback: string) => fallback }))
vi.mock('../state/api/apiTokens', () => mocks)
vi.mock('../state/api/sessions', () => mocks)
vi.mock('../state/auth', () => mocks)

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
let runsServer: boolean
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
const becomeAdmin = () => {
  runsServer = true
  return refresh()
}
const mount = () => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(ApiTokensSettings, null)), root))
  return settle()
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
const createdFrom = ({ name, scopes = null }: CreateApiTokenBody) => ({
  api_token: tokenOf('new', name, { scopes }),
  token: 'aur_pat_secret',
})
/** As Chromium does with a focused element that is disabled, which jsdom leaves its focus. */
const loseFocus = () => {
  button('Edit Script').focus()
  button('Edit Script').blur()
  expect(document.activeElement).toBe(document.body)
}
/** jsdom lays nothing out: every element is at 0, which is not in view. */
const scrollTo = (element: Element, top: number) =>
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 360, 200))
const listReads = () => mocks.listApiTokens.mock.calls.length
const row = (name: string) =>
  [...root.querySelectorAll('li')].find((li) => li.querySelector('.api-tokens-name')?.textContent === name)!

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 28, 14) })
  vi.stubGlobal('confirm', confirm)
  confirm.mockReturnValue(true)
  mocks.auth.value.is_admin = false
  runsServer = false
  document.body.append(root)
  tokens = [tokenOf('a', 'Phone', { used_scopes: ['source:owntracks'] }), tokenOf('b', 'Script')]
  mocks.listApiTokens.mockImplementation(async () => tokens)
  mocks.createApiToken.mockImplementation(async (body: CreateApiTokenBody) => createdFrom(body))
  mocks.updateApiToken.mockImplementation(async (id: string, patch: UpdateApiTokenBody) => {
    tokens = tokens.map((token) => (token.id === id ? ({ ...token, ...patch } as ApiToken) : token))
    return tokens.find((token) => token.id === id)
  })
  mocks.revokeApiToken.mockImplementation(async (id: string) => {
    tokens = tokens.filter((token) => token.id !== id)
  })
  mocks.getSession.mockImplementation(async () => ({
    is_admin: runsServer,
    success: true,
    username: 'alice',
  }))
  await mount()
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
    expect(root.textContent).not.toContain('This page does not know')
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
      { expires_at: null, name: 'Script', scopes: ['account'] },
    ])
  })

  it('gives what is ticked, with reading ticked to begin with', async () => {
    await enter('#new-api-token-name', 'Food script')
    await click(find('#new-api-token-areas'))
    expect(find<HTMLInputElement>('#new-api-token-may-read').checked).toBe(true)
    await click(find('#new-api-token-may-write-food'))
    await click(create())
    expect(mocks.createApiToken.mock.calls.map(([body]) => body)).toEqual([
      { expires_at: null, name: 'Food script', scopes: ['read', 'write:food'] },
    ])
  })

  it('has the choice that a refusal tells its reader to make', async () => {
    const labels = (type: string) =>
      [...root.querySelectorAll(`input[type="${type}"]`)].map(
        ({ id }) => find(`label[for="${id}"]`).textContent,
      )
    expect(labels('radio')).toEqual([
      'One data source',
      'Read my data',
      'Read and change chosen parts',
      'Full access',
    ])
    await click(find('#new-api-token-areas'))
    expect(labels('checkbox')).toEqual(
      (['read', ...writeTokenScopes] as const).map((scope) => tokenScopeInfo[scope].label),
    )
    expect(root.textContent).not.toMatch(/scope/i)
  })

  it('ties what it says of a choice to that choice', async () => {
    await becomeAdmin()
    const help = (id: string) => {
      const describedBy = find(`#new-api-token-${id}`).getAttribute('aria-describedby')
      return describedBy && find(`#${describedBy}`).textContent
    }
    await click(find('#new-api-token-read'))
    expect(help('read')).toBe('It can read all your data, and change nothing.')
    expect(help('full')).toBe('Read and change all your data.')
    expect(help('areas')).toBeNull()
    await click(find('#new-api-token-areas'))
    expect(help('areas')).toMatch(/^Your own rules run on what it changes: /)
    expect(help('may-read')).toContain('all your settings with “Change settings”')
    expect(help('may-write-social')).toBe(
      'Sharing can make any of your data public, whatever else is ticked, also by rules that share new activities.',
    )
    expect(help('may-write-locations')).toBeNull()
    expect(help('may-admin')).toContain('See every account')
    await click(find('#new-api-token-full'))
    expect(help('full')).toBe('Read and change all your data.')
  })

  it.each(['source', 'read', 'areas', 'full'])('has no id twice, for %s', async (use) => {
    await becomeAdmin()
    await click(find(`#new-api-token-${use}`))
    await click(button('Edit Phone'))
    const ids = [...root.querySelectorAll('[id]')].map(({ id }) => id)
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([])
  })

  it('lets only an admin choose to run the server, which is not chosen to begin with', async () => {
    await enter('#new-api-token-name', 'Script')
    await click(find('#new-api-token-full'))
    expect(root.querySelector('#new-api-token-may-admin')).toBeNull()

    await becomeAdmin()
    await enter('#new-api-token-name', 'Admin script')
    expect(find<HTMLInputElement>('#new-api-token-may-admin').checked).toBe(false)
    await click(create())
    await enter('#new-api-token-name', 'Server script')
    await click(find('#new-api-token-full'))
    await click(find('#new-api-token-may-admin'))
    await click(create())
    expect(mocks.createApiToken.mock.calls.map(([body]) => body)).toEqual([
      { expires_at: null, name: 'Admin script', scopes: ['account'] },
      { expires_at: null, name: 'Server script', scopes: null },
    ])
  })

  it.each([
    ['the sign-in is from before its user became one', false, true],
    ['its user is no longer one', true, false],
  ])('goes by what the server says of an admin when %s', async (_case, atSignIn, now) => {
    act(() => render(null, root))
    mocks.auth.value.is_admin = atSignIn
    runsServer = now
    await mount()
    await click(find('#new-api-token-full'))
    expect(root.querySelector('#new-api-token-may-admin') !== null).toBe(now)
  })

  it.each([true, false])(
    'asks an admin (%s) by the sign-in while the server does not say',
    async (atSignIn) => {
      act(() => render(null, root))
      mocks.auth.value.is_admin = atSignIn
      mocks.getSession.mockRejectedValue(new Error('offline'))
      await mount()
      await enter('#new-api-token-name', 'Script')
      await click(find('#new-api-token-full'))
      expect(root.querySelector('#new-api-token-may-admin') !== null).toBe(atSignIn)
      await click(create())
      expect(mocks.createApiToken.mock.calls.map(([body]) => body)).toEqual([
        { expires_at: null, name: 'Script', scopes: ['account'] },
      ])
    },
  )

  it('reads the list again after', async () => {
    const reads = listReads()
    await enter('#new-api-token-name', 'Script')
    await click(find('#new-api-token-full'))
    await click(create())
    expect(listReads()).toBe(reads + 1)
    expect(find<HTMLInputElement>('#new-api-token-name').value).toBe('')
  })

  it('keeps what is typed for the next one meanwhile', async () => {
    const answer = Promise.withResolvers<ReturnType<typeof createdFrom>>()
    mocks.createApiToken.mockReturnValueOnce(answer.promise)
    await enter('#new-api-token-name', 'Script')
    await click(find('#new-api-token-full'))
    await click(create())
    await enter('#new-api-token-name', 'Next')
    answer.resolve(createdFrom({ name: 'Script' }))
    await settle()
    expect(find<HTMLInputElement>('[aria-label="New API token"]').value).toBe('aur_pat_secret')
    expect(find<HTMLInputElement>('#new-api-token-name').value).toBe('Next')
  })

  it.each([
    ['to the button when it failed', false, () => button('Create token')],
    ['to the new token when there is one', true, () => find('[aria-label="New API token"]')],
  ])('gives the focus the button lost %s', async (_name, isCreated, focused) => {
    const answer = Promise.withResolvers<ReturnType<typeof createdFrom>>()
    mocks.createApiToken.mockReturnValueOnce(answer.promise)
    await enter('#new-api-token-name', 'New')
    await click(find('#new-api-token-full'))
    create().focus()
    await click(create())
    loseFocus()
    if (isCreated) answer.resolve(createdFrom({ name: 'New' }))
    else answer.reject(new Error('offline'))
    await settle()
    expect(document.activeElement).toBe(focused())
  })

  it('says so when the chosen day has begun since', async () => {
    await enter('#new-api-token-name', 'Script')
    await click(find('#new-api-token-full'))
    await enter('#new-api-token-expiry', 'date', 'change')
    await enter('#new-api-token-date', '2026-12-29')
    expect(find('#new-api-token-date-help').textContent).toBe('It stops working at the end of that day.')

    vi.setSystemTime(new Date(2026, 11, 29, 0, 0, 30))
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
      'Limit "Phone"? It can then only do this: Send your location from OwnTracks. Anything that uses it for something else stops working.',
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

  it('opens on what it may do, so that one part more is one tick', async () => {
    tokens = [tokenOf('a', 'Phone', { scopes: ['read', 'write:body'] })]
    await refresh()
    await click(button('Edit Phone'))
    await click(find('#api-token-a-may-write-food'))
    await click(button('Save'))
    expect(confirm).toHaveBeenLastCalledWith(
      'Change what "Phone" may do? Anyone who has it can then do this: Read all your data · Change body metrics and lab reports · Change meals and food items.',
    )
    expect(mocks.updateApiToken.mock.calls).toEqual([['a', { scopes: ['read', 'write:body', 'write:food'] }]])
  })

  it('tells an admin which token may run the server, and asks before one may', async () => {
    tokens = [tokenOf('a', 'Phone'), tokenOf('b', 'Script', { scopes: ['account'] })]
    await becomeAdmin()
    expect(row('Phone').textContent).toContain('Read and change all your data · Run this server')
    expect(row('Script').textContent).not.toContain('Run this server')

    await click(button('Edit Script'))
    await click(find('#api-token-b-may-admin'))
    await click(button('Save'))
    expect(confirm).toHaveBeenLastCalledWith(
      'Let "Script" run this server? Anyone who has it can then do this: Read and change all your data · Run this server.',
    )
    expect(mocks.updateApiToken.mock.calls).toEqual([['b', { scopes: null }]])
  })

  it('limits it to the parts the offer names', async () => {
    tokens = [tokenOf('a', 'Phone', { used_scopes: ['write:food', 'read'] })]
    await refresh()
    await click(button('Limit to that'))
    expect(mocks.updateApiToken.mock.calls).toEqual([['a', { scopes: ['read', 'write:food'] }]])
    expect(row('Phone').textContent).toContain('Read all your data · Change meals and food items')
  })

  it('keeps an access this page does not know through a rename', async () => {
    tokens = [tokenOf('a', 'Phone', { scopes: ['read', 'write:dreams'] as ApiToken['scopes'] })]
    await refresh()
    expect(row('Phone').textContent).toContain('Limited access')
    await click(button('Edit Phone'))
    const says = () => {
      const describedBy = find('.api-tokens-edit .api-token-access').getAttribute('aria-describedby')
      return describedBy && find(`#${describedBy}`).textContent
    }
    expect(says()).toContain('This page does not know what this token may do.')
    await enter('#api-token-a-name', 'New phone')
    await click(button('Save'))
    expect(mocks.updateApiToken.mock.calls).toEqual([['a', { name: 'New phone' }]])

    await click(button('Edit New phone'))
    await click(find('#api-token-a-read'))
    expect(says()).toBeNull()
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
    vi.setSystemTime(new Date(2026, 11, 29, 0, 0, 30))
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

  it('a new token is shown, in the list too', async () => {
    client.setQueryData(['apiTokens'], [])
    await settle()
    expect(root.textContent).toContain('No API tokens yet.')
    await enter('#new-api-token-name', 'First')
    await click(find('#new-api-token-read'))
    await click(button('Create token'))
    expect(find<HTMLInputElement>('[aria-label="New API token"]').value).toBe('aur_pat_secret')
    expect(root.textContent).not.toContain('No API tokens yet.')
    expect(row('First').textContent).toContain('Read all your data')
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
    ['lost it when it was disabled', () => document.body],
  ])('the focus goes to Edit when it is done, and Save %s', async (_name, focused) => {
    const save = holdSave()
    await rename()
    if (focused() === document.body) loseFocus()
    expect(document.activeElement).toBe(focused())
    await save.finish()
    expect(root.querySelector('#api-token-a-name')).toBeNull()
    expect(document.activeElement).toBe(button('Edit New phone'))
  })

  it('the focus goes back into the form when it fails', async () => {
    await click(button('Edit Phone'))
    await enter('#api-token-a-name', 'New phone')
    find('#api-token-a-name').focus()
    const save = holdSave()
    await click(button('Save'))
    loseFocus()
    await save.fail()
    expect(document.activeElement).toBe(find('#api-token-a-name'))
  })

  it('the focus is left alone when it fails and the user has gone on', async () => {
    const save = holdSave()
    await rename()
    button('Edit Script').focus()
    await save.fail()
    expect(document.activeElement).toBe(button('Edit Script'))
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
