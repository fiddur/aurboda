import type { ApiToken } from '@aurboda/api-spec'

import axios from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { apiTokenErrorMessage, createApiToken, listApiTokens, updateApiToken } from './apiTokens'

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof axios }>()
  return {
    default: {
      ...actual.default,
      delete: vi.fn(),
      get: vi.fn(),
      isAxiosError: actual.default.isAxiosError,
      patch: vi.fn(),
      post: vi.fn(),
    },
  }
})
vi.mock('../../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../auth', () => ({ auth: { value: { token: 't' } } }))

const SECRET = 'aur_pat_secret'
const headers = { headers: { Authorization: 'Bearer t' } }

const token: ApiToken = {
  created_at: '2026-12-28T12:00:00.000Z',
  expired: false,
  expires_at: null,
  id: 'a1',
  last_used_at: null,
  name: 'Phone',
  scopes: null,
  used_scopes: [],
  used_scopes_since: '2026-12-28T12:00:00.000Z',
}

/** As a server from before scopes and expiry lists it. */
const olderToken = { created_at: token.created_at, id: token.id, last_used_at: null, name: token.name }

const answers = (api_token: object) =>
  vi.mocked(axios.post).mockResolvedValue({ data: { api_token, success: true, token: SECRET } })

const refusal = async (creating: Promise<unknown>): Promise<Error> => {
  const outcome = await creating.catch((error: unknown) => error)
  if (!(outcome instanceof Error)) throw new Error('the token was not refused')
  return outcome
}

const MESSAGE = 'The server is being updated and could not limit the token. Reload the page and try again.'

beforeEach(() => {
  for (const method of [axios.delete, axios.get, axios.patch, axios.post]) vi.mocked(method).mockReset()
  vi.mocked(axios.delete).mockResolvedValue({ data: { success: true } })
})

describe('createApiToken', () => {
  it('sends the scope and expiry asked for', async () => {
    const limits = { expires_at: '2027-01-15T22:59:59.999Z', scopes: ['source:owntracks' as const] }
    answers({ ...token, ...limits })
    const created = await createApiToken({ name: 'Phone', ...limits })

    expect(vi.mocked(axios.post).mock.calls).toEqual([
      ['http://api.test/auth/tokens', { name: 'Phone', ...limits }, headers],
    ])
    expect(created).toMatchObject({ api_token: limits, token: SECRET })
    expect(axios.delete).not.toHaveBeenCalled()
  })

  it('accepts a full token that never expires when that was asked for, from an older server too', async () => {
    for (const answered of [token, olderToken]) {
      answers(answered)
      expect((await createApiToken({ name: 'Phone' })).token).toBe(SECRET)
      expect((await createApiToken({ expires_at: null, name: 'Phone', scopes: null })).token).toBe(SECRET)
    }
    expect(axios.delete).not.toHaveBeenCalled()
  })

  it.each<[string, object, Parameters<typeof createApiToken>[0]]>([
    ['the scope left out', olderToken, { name: 'Phone', scopes: ['source:owntracks'] }],
    ['full access', token, { name: 'Phone', scopes: ['source:owntracks'] }],
    [
      'another scope',
      { ...token, scopes: ['source:scrobbles'] },
      { name: 'Phone', scopes: ['source:owntracks'] },
    ],
    ['one scope left out', { ...token, scopes: ['read'] }, { name: 'Phone', scopes: ['read', 'write:food'] }],
    [
      'one scope more',
      { ...token, scopes: ['read', 'write:food'] },
      { name: 'Phone', scopes: ['write:food'] },
    ],
    ['no scope at all', { ...token, scopes: [] }, { name: 'Phone', scopes: null }],
    ['the expiry left out', olderToken, { expires_at: '2027-01-15T22:59:59.999Z', name: 'Phone' }],
    [
      'another expiry',
      { ...token, expires_at: '2027-01-16T22:59:59.999Z' },
      { expires_at: '2027-01-15T22:59:59.999Z', name: 'Phone' },
    ],
  ])('revokes and refuses a token the server did not limit: %s', async (_name, answered, body) => {
    answers(answered)
    const error = await refusal(createApiToken(body))
    expect(error.message).toBe(MESSAGE)
    expect(vi.mocked(axios.delete).mock.calls).toEqual([['http://api.test/auth/tokens/a1', headers]])
  })

  it('refuses it also when the revoke fails, and the error does not contain the secret', async () => {
    answers(olderToken)
    vi.mocked(axios.delete).mockRejectedValue(new Error(`no such ${SECRET}`))
    const error = await refusal(createApiToken({ name: 'Phone', scopes: ['source:owntracks'] }))
    expect(error.message).toBe(MESSAGE)
    expect(error.cause).toBeUndefined()
    expect(JSON.stringify({ ...error, stack: error.stack })).not.toContain(SECRET)
  })

  it('accepts the scopes in the order the server keeps them in', async () => {
    answers({ ...token, scopes: ['read', 'write:body', 'write:food'] })
    const created = await createApiToken({ name: 'Phone', scopes: ['write:food', 'read', 'write:body'] })
    expect(created.token).toBe(SECRET)
    expect(axios.delete).not.toHaveBeenCalled()
  })

  it('accepts the same instant written differently', async () => {
    answers({ ...token, expires_at: '2027-01-15T22:59:59.999Z' })
    const created = await createApiToken({ expires_at: '2027-01-15T23:59:59.999+01:00', name: 'Phone' })
    expect(created.token).toBe(SECRET)
    expect(axios.delete).not.toHaveBeenCalled()
  })
})

describe('apiTokenErrorMessage', () => {
  const refusedWith = (data: object) =>
    new axios.AxiosError('Request failed', '400', undefined, undefined, { data, status: 400 } as never)

  it('says that the token was not limited, what the server said, or the fallback', async () => {
    answers(olderToken)
    const notLimited = await refusal(createApiToken({ name: 'Phone', scopes: ['source:owntracks'] }))
    expect(apiTokenErrorMessage(notLimited, 'Not created')).toBe(MESSAGE)

    const refused = refusedWith({ error: 'You have 50 API tokens already.' })
    expect(apiTokenErrorMessage(refused, 'Not created')).toBe('You have 50 API tokens already.')
    expect(apiTokenErrorMessage(new Error('Network Error'), 'Not created')).toBe('Not created')
  })

  it('says it of a server that does not know the scopes, not which ones that server takes', () => {
    const wrong = 'Invalid option: expected one of "source:owntracks"|"source:scrobbles"'
    const refused = refusedWith({
      details: { scopes: [wrong] },
      error: `Invalid request: scopes: ${wrong}`,
      success: false,
    })
    expect(apiTokenErrorMessage(refused, 'Not created')).toBe(MESSAGE)

    const other = { details: { name: ['Too big'] }, error: 'Invalid request: name: Too big', success: false }
    expect(apiTokenErrorMessage(refusedWith(other), 'Not created')).toBe('Invalid request: name: Too big')
  })
})

describe('listApiTokens', () => {
  it('fills in the fields an older server leaves out', async () => {
    const limited = {
      ...token,
      expires_at: '2027-01-15T22:59:59.999Z',
      id: 'b2',
      scopes: ['source:owntracks'],
    }
    vi.mocked(axios.get).mockResolvedValue({ data: { success: true, tokens: [olderToken, limited] } })
    expect(await listApiTokens()).toEqual([{ ...token, used_scopes_since: null }, limited])
  })
})

describe('updateApiToken', () => {
  it('PATCHes only the given fields', async () => {
    vi.mocked(axios.patch).mockResolvedValue({ data: { api_token: token, success: true } })
    expect(await updateApiToken('a/1', { expires_at: null })).toEqual(token)
    expect(vi.mocked(axios.patch).mock.calls).toEqual([
      ['http://api.test/auth/tokens/a%2F1', { expires_at: null }, headers],
    ])
  })
})
