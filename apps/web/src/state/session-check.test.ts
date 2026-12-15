import { describe, expect, it, vi } from 'vitest'

import { createSessionCheck, type SessionCheckDeps } from './session-check'

const setup = (overrides: Partial<SessionCheckDeps> = {}) => {
  let current: string | undefined = 'tok'
  const deps = {
    adopt: vi.fn((token: string) => {
      current = token
    }),
    currentToken: () => current,
    embedded: () => false,
    probe: vi.fn(async (_token: string) => 401),
    signOut: vi.fn(),
    storedToken: () => current,
    ...overrides,
  }
  return { check: createSessionCheck(deps), deps }
}

describe('createSessionCheck', () => {
  it('does nothing when embedded in the app', async () => {
    const { check, deps } = setup({ embedded: () => true })
    check('Bearer tok')
    await vi.waitFor(() => expect(deps.probe).not.toHaveBeenCalled())
    expect(deps.signOut).not.toHaveBeenCalled()
  })

  it('ignores a 401 for a token other than the current one', async () => {
    const { check, deps } = setup()
    check('Bearer older')
    check(undefined)
    expect(deps.probe).not.toHaveBeenCalled()
  })

  it('adopts a different token another tab stored, without probing', () => {
    const { check, deps } = setup({ storedToken: () => 'newer' })
    check('Bearer tok')
    expect(deps.adopt).toHaveBeenCalledWith('newer')
    expect(deps.probe).not.toHaveBeenCalled()
    expect(deps.signOut).not.toHaveBeenCalled()
  })

  it('signs out once when the probe is refused too, however many 401s came at once', async () => {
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
    await vi.waitFor(() => expect(deps.signOut).toHaveBeenCalledTimes(1))
  })

  it('stays signed in when the probe succeeds or fails to reach the server', async () => {
    const ok = setup({ probe: vi.fn(async () => 200) })
    ok.check('Bearer tok')
    await vi.waitFor(() => expect(ok.deps.probe).toHaveBeenCalled())
    await Promise.resolve()
    expect(ok.deps.signOut).not.toHaveBeenCalled()

    const offline = setup({
      probe: vi.fn(async () => {
        throw new Error('network')
      }),
    })
    offline.check('Bearer tok')
    await vi.waitFor(() => expect(offline.deps.probe).toHaveBeenCalled())
    await Promise.resolve()
    expect(offline.deps.signOut).not.toHaveBeenCalled()
  })

  it('does not sign out when the token changed while probing', async () => {
    let current: string | undefined = 'tok'
    const { check, deps } = setup({
      currentToken: () => current,
      probe: vi.fn(async () => {
        current = 'fresh'
        return 401
      }),
      storedToken: () => undefined,
    })
    check('Bearer tok')
    await vi.waitFor(() => expect(deps.probe).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(deps.signOut).not.toHaveBeenCalled()
  })
})
