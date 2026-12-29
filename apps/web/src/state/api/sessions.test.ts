import axios from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { isEmbedded } from '../../embed'
import { auth, storedAuth } from '../auth'
import { leaveEndedSession } from '../leave-session'
import { changeMyPassword, removeMyPassword } from './account-email'
import { getSession, renewSessionToken, signOutEverywhere } from './sessions'

vi.mock('axios', () => ({ default: { delete: vi.fn(), get: vi.fn(), post: vi.fn() } }))
vi.mock('../../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../../embed', () => ({ isEmbedded: vi.fn(() => false) }))
vi.mock('../auth', () => ({ auth: { value: {} }, storedAuth: vi.fn() }))
vi.mock('../leave-session', () => ({ leaveEndedSession: vi.fn() }))

const headers = { headers: { Authorization: 'Bearer old' } }

beforeEach(() => {
  for (const request of [axios.delete, axios.post]) {
    vi.mocked(request)
      .mockReset()
      .mockResolvedValue({ data: { success: true, token: 'new' } })
  }
  auth.value = { is_admin: true, token: 'old', token_renewed_at: 5, user: 'alice' }
  vi.mocked(leaveEndedSession).mockClear()
  vi.mocked(isEmbedded).mockReturnValue(false)
  vi.mocked(storedAuth).mockImplementation(() => auth.value)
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

describe.each([
  ['signing out everywhere', () => signOutEverywhere()],
  ['a password change', () => changeMyPassword({ current_password: 'a', new_password: 'b' })],
  ['a password removal', () => removeMyPassword({ current_password: 'a' })],
])('the session %s answers', (_label, act) => {
  const bob = { token: 'bobs', token_renewed_at: 7, user: 'bob' }

  it('takes the place of a token of the same account that came meanwhile', async () => {
    const done = act()
    auth.value = { ...auth.value, token: 'renewed' }
    await done
    expect(auth.value).toMatchObject({ is_admin: true, token: 'new', user: 'alice' })
  })

  it.each([
    ['another account signed in', bob],
    ['this tab signed out', {}],
  ])('is not stored when %s meanwhile, in the app neither', async (_case, now) => {
    for (const embedded of [false, true]) {
      vi.mocked(isEmbedded).mockReturnValue(embedded)
      auth.value = { token: 'old', user: 'alice' }
      const done = act()
      auth.value = now
      await done
      expect(auth.value).toBe(now)
    }
    expect(leaveEndedSession).not.toHaveBeenCalled()
  })

  it.each([
    ['another account signed in', bob],
    ['the account signed out', {}],
  ])('is not stored when in another tab %s, and this one leaves its ended session', async (_case, saved) => {
    const before = auth.value
    const done = act()
    vi.mocked(storedAuth).mockReturnValue(saved)
    await done
    expect(auth.value).toBe(before)
    expect(leaveEndedSession).toHaveBeenCalledOnce()
  })

  it('is taken over in the app, whose page stores nothing in the browser', async () => {
    vi.mocked(isEmbedded).mockReturnValue(true)
    vi.mocked(storedAuth).mockReturnValue({})
    await act()
    expect(auth.value).toMatchObject({ token: 'new', user: 'alice' })
    expect(leaveEndedSession).not.toHaveBeenCalled()
  })
})
