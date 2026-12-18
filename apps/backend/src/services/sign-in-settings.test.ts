import { describe, expect, test, vi } from 'vitest'

import type { CentralDb } from './central-db.ts'

import {
  createSignInSettingsAdmin,
  PASSWORD_OFF_LOCKOUT_ERROR,
  readPasswordSignIn,
  readSignInSettings,
} from './sign-in-settings.ts'

const memoryStore = (initial: Record<string, unknown> = {}) => {
  const values: Record<string, unknown> = { ...initial }
  const setServerSetting = vi.fn(async (key: string, value: unknown) => {
    values[key] = value
  })
  const store = {
    getServerSetting: async (key: string) => values[key] ?? null,
    setServerSetting,
  } as unknown as Pick<CentralDb, 'getServerSetting' | 'setServerSetting'>
  return { setServerSetting, store }
}

const setup = ({
  initial = {} as Record<string, unknown>,
  otherWayIn = true,
  passwordOnlyAccounts = 3,
} = {}) => {
  const { store, setServerSetting } = memoryStore(initial)
  const audit = vi.fn(async () => {})
  const passwordOnly = {
    countPasswordOnly: vi.fn(async () => passwordOnlyAccounts),
    hasOtherWayIn: vi.fn(async () => otherWayIn),
    refreshPasskeyCounts: vi.fn(async () => {}),
  }
  const admin = createSignInSettingsAdmin({ audit, centralDb: store, passwordOnly })
  return { admin, audit, passwordOnly, setServerSetting }
}

describe('sign-in settings', () => {
  test('both switches are on when never set', async () => {
    expect(await readSignInSettings(memoryStore().store)).toEqual({
      dynamic_registration: true,
      password_sign_in: true,
    })
    expect(
      await readSignInSettings(
        memoryStore({ oidc_dynamic_registration: false, password_sign_in: false }).store,
      ),
    ).toEqual({ dynamic_registration: false, password_sign_in: false })
    expect(await readPasswordSignIn(memoryStore().store)).toBe(true)
    expect(await readPasswordSignIn(memoryStore({ password_sign_in: false }).store)).toBe(false)
  })

  test('read counts every uncounted account first, then the password-only accounts', async () => {
    const { admin, passwordOnly } = setup()
    expect(await admin.read()).toEqual({
      dynamic_registration: true,
      password_only_accounts: 3,
      password_sign_in: true,
    })
    expect(passwordOnly.refreshPasskeyCounts.mock.invocationCallOrder[0]).toBeLessThan(
      passwordOnly.countPasswordOnly.mock.invocationCallOrder[0],
    )
  })

  test('update writes only what is given and answers the settings as they now stand', async () => {
    const { admin, setServerSetting } = setup()
    expect(await admin.update('fiddur', { dynamic_registration: false })).toEqual({
      ok: true,
      settings: { dynamic_registration: false, password_only_accounts: 3, password_sign_in: true },
    })
    expect(setServerSetting).toHaveBeenCalledWith('oidc_dynamic_registration', false)
    expect(setServerSetting).toHaveBeenCalledTimes(1)
    setServerSetting.mockClear()
    await admin.update('fiddur', {})
    expect(setServerSetting).not.toHaveBeenCalled()
  })

  test("the admin's change is audited once, and not when nothing changes", async () => {
    const { admin, audit } = setup()
    await admin.update('fiddur', { dynamic_registration: true, password_sign_in: true })
    expect(audit).not.toHaveBeenCalled()
    await admin.update('fiddur', { dynamic_registration: false })
    expect(audit).toHaveBeenCalledWith('fiddur', expect.stringContaining('off'), {
      dynamic_registration: false,
    })
    await admin.update('fiddur', { password_sign_in: false })
    expect(audit).toHaveBeenLastCalledWith('fiddur', 'Turned password sign-in off', {
      password_only_accounts: 3,
      password_sign_in: false,
    })
  })

  test('turning passwords off is refused while the admin has no other way in', async () => {
    const { admin, passwordOnly, setServerSetting, audit } = setup({ otherWayIn: false })
    expect(await admin.update('fiddur', { dynamic_registration: false, password_sign_in: false })).toEqual({
      error: PASSWORD_OFF_LOCKOUT_ERROR,
      ok: false,
      status: 409,
    })
    expect(passwordOnly.hasOtherWayIn).toHaveBeenCalledWith('fiddur')
    expect(setServerSetting).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
  })

  test('turning passwords on, or off while already off, needs no other way in', async () => {
    const off = setup({ initial: { password_sign_in: false }, otherWayIn: false })
    expect((await off.admin.update('fiddur', { password_sign_in: false })).ok).toBe(true)
    expect((await off.admin.update('fiddur', { password_sign_in: true })).ok).toBe(true)
    expect(off.passwordOnly.hasOtherWayIn).not.toHaveBeenCalled()
  })
})
