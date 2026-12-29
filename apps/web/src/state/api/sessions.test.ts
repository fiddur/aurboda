import axios from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { auth } from '../auth'
import { changeMyPassword, removeMyPassword } from './account-email'
import { getSession, renewSessionToken, signOutEverywhere } from './sessions'

vi.mock('axios', () => ({ default: { delete: vi.fn(), get: vi.fn(), post: vi.fn() } }))
vi.mock('../../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../auth', () => ({ auth: { value: {} } }))

const headers = { headers: { Authorization: 'Bearer old' } }

beforeEach(() => {
  for (const request of [axios.delete, axios.post]) {
    vi.mocked(request)
      .mockReset()
      .mockResolvedValue({ data: { success: true, token: 'new' } })
  }
  auth.value = { is_admin: true, token: 'old', token_renewed_at: 5, user: 'alice' }
})

describe('getSession', () => {
  it('answers what the server says of the session held', async () => {
    const session = { is_admin: false, success: true, username: 'alice' }
    vi.mocked(axios.get).mockResolvedValue({ data: session })
    expect(await getSession()).toEqual(session)
    expect(axios.get).toHaveBeenCalledWith('http://api.test/auth/session', headers)
  })
})

describe('signOutEverywhere', () => {
  it('keeps this browser signed in with the token it answers, stamped as just renewed', async () => {
    auth.value = { ...auth.value, confirmed_for: 'a' }
    const before = Date.now()
    expect(await signOutEverywhere()).toBe('new')
    expect(axios.post).toHaveBeenCalledWith('http://api.test/auth/sessions/revoke-all', {}, headers)
    expect(auth.value).toMatchObject({ confirmed_for: 'a', is_admin: true, token: 'new', user: 'alice' })
    expect(auth.value.token_renewed_at).toBeGreaterThanOrEqual(before)
  })

  it('leaves the session alone when it fails', async () => {
    vi.mocked(axios.post).mockRejectedValue(new Error('409'))
    await expect(signOutEverywhere()).rejects.toThrow('409')
    expect(auth.value.token).toBe('old')
  })
})

describe('renewSessionToken', () => {
  it('asks with the given token and leaves storing to the caller', async () => {
    expect(await renewSessionToken('old')).toBe('new')
    expect(axios.post).toHaveBeenCalledWith('http://api.test/auth/session/renew', {}, headers)
    expect(auth.value.token).toBe('old')
  })
})

describe('changeMyPassword and removeMyPassword', () => {
  it.each([
    ['a change', () => changeMyPassword({ current_password: 'a', new_password: 'b' })],
    ['a removal', () => removeMyPassword({ current_password: 'a' })],
  ])('stores the token of %s as due, and as the answer to no prompt', async (_label, act) => {
    auth.value = { ...auth.value, confirmed_for: 'a' }
    await act()
    expect(auth.value).toEqual({ is_admin: true, token: 'new', user: 'alice' })
  })
})
