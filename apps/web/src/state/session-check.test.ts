import { describe, expect, it, vi } from 'vitest'

import type { AuthState } from './auth'

import { createSessionCheck, type SessionCheckDeps } from './session-check'

const newer = { token: 'newer', token_renewed_at: 5, user: 'alice' }
const bob = { token: 'bobs', user: 'bob' }
const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

const setup = (overrides: Partial<SessionCheckDeps> = {}) => {
  let current: AuthState = { token: 'tok', user: 'alice' }
  const deps = {
    adopt: vi.fn((state: AuthState) => {
      current = state
    }),
    current: () => current,
    embedded: () => false,
    leave: vi.fn(),
    probe: vi.fn(async (_token: string) => 401),
    stored: () => current,
    ...overrides,
  }
  return { check: createSessionCheck(deps), deps }
}

describe('createSessionCheck', () => {
  it('does nothing when embedded in the app', async () => {
    const { check, deps } = setup({ embedded: () => true })
    check('Bearer tok')
    await vi.waitFor(() => expect(deps.probe).not.toHaveBeenCalled())
    expect(deps.leave).not.toHaveBeenCalled()
  })

  it('ignores a 401 for a token other than the current one', async () => {
    const { check, deps } = setup()
    check('Bearer older')
    check(undefined)
    expect(deps.probe).not.toHaveBeenCalled()
  })

  it('adopts a newer session of the account that another tab stored, without probing', () => {
    const { check, deps } = setup({ stored: () => newer })
    check('Bearer tok')
    expect(deps.adopt).toHaveBeenCalledWith(newer)
    expect(deps.probe).not.toHaveBeenCalled()
    expect(deps.leave).not.toHaveBeenCalled()
  })

  it('leaves once when the probe is refused too, however many 401s came at once', async () => {
    let answer: (status: number) => void = () => {}
    const probe = vi.fn(
      (_token: string) =>
        new Promise<number>((resolve) => {
          answer = resolve
        }),
    )
    const { check, deps } = setup({ probe })
    check('Bearer tok')
    check('Bearer tok')
    check('Bearer tok')
    expect(probe).toHaveBeenCalledTimes(1)
    expect(probe).toHaveBeenCalledWith('tok')
    answer(401)
    await vi.waitFor(() => expect(deps.leave).toHaveBeenCalledTimes(1))
  })

  it('stays signed in when the probe succeeds or fails to reach the server', async () => {
    const ok = setup({ probe: vi.fn(async () => 200) })
    ok.check('Bearer tok')
    await vi.waitFor(() => expect(ok.deps.probe).toHaveBeenCalled())
    await Promise.resolve()
    expect(ok.deps.leave).not.toHaveBeenCalled()

    const offline = setup({
      probe: vi.fn(async () => {
        throw new Error('network')
      }),
    })
    offline.check('Bearer tok')
    await vi.waitFor(() => expect(offline.deps.probe).toHaveBeenCalled())
    await Promise.resolve()
    expect(offline.deps.leave).not.toHaveBeenCalled()
  })

  it('stays when the server cannot say, and asks again at the next 401', async () => {
    const probe = vi.fn(async () => 503).mockResolvedValueOnce(503)
    const { check, deps } = setup({ probe })
    check('Bearer tok')
    await settled()
    expect(deps.leave).not.toHaveBeenCalled()
    probe.mockResolvedValueOnce(401)
    check('Bearer tok')
    await settled()
    expect(deps.leave).toHaveBeenCalledOnce()
  })

  it('stays when the token changed while probing', async () => {
    let current: AuthState = { token: 'tok', user: 'alice' }
    const { check, deps } = setup({
      current: () => current,
      probe: vi.fn(async () => {
        current = { token: 'fresh', user: 'alice' }
        return 401
      }),
      stored: () => ({}),
    })
    check('Bearer tok')
    await settled()
    expect(deps.probe).toHaveBeenCalled()
    expect(deps.leave).not.toHaveBeenCalled()
  })

  it.each([
    ['stays with its own session while that works', 200, 0],
    ['leaves once its own session has ended', 401, 1],
  ])('never adopts the session of another account: %s', async (_case, status, left) => {
    const { check, deps } = setup({ probe: vi.fn(async () => status), stored: () => bob })
    check('Bearer tok')
    await settled()
    expect(deps.probe).toHaveBeenCalledWith('tok')
    expect(deps.adopt).not.toHaveBeenCalled()
    expect(deps.leave).toHaveBeenCalledTimes(left)
  })

  it('adopts a newer session that another tab stored while probing', async () => {
    let stored: AuthState = { token: 'tok', user: 'alice' }
    const { check, deps } = setup({
      probe: vi.fn(async () => {
        stored = newer
        return 401
      }),
      stored: () => stored,
    })
    check('Bearer tok')
    await settled()
    expect(deps.adopt).toHaveBeenCalledWith(newer)
    expect(deps.leave).not.toHaveBeenCalled()
  })
})
