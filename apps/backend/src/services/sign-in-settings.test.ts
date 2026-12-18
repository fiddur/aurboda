import { describe, expect, test, vi } from 'vitest'

import type { CentralDb } from './central-db.ts'

import { createSignInSettingsAdmin, readSignInSettings, updateSignInSettings } from './sign-in-settings.ts'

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

describe('sign-in settings', () => {
  test('dynamic registration is on when never set', async () => {
    expect(await readSignInSettings(memoryStore().store)).toEqual({ dynamic_registration: true })
    expect(await readSignInSettings(memoryStore({ oidc_dynamic_registration: false }).store)).toEqual({
      dynamic_registration: false,
    })
  })

  test('update writes only what is given and answers the settings as they now stand', async () => {
    const { store, setServerSetting } = memoryStore()
    expect(await updateSignInSettings(store, { dynamic_registration: false })).toEqual({
      dynamic_registration: false,
    })
    expect(setServerSetting).toHaveBeenCalledWith('oidc_dynamic_registration', false)
    setServerSetting.mockClear()
    expect(await updateSignInSettings(store, {})).toEqual({ dynamic_registration: false })
    expect(setServerSetting).not.toHaveBeenCalled()
  })

  test("the admin's change is audited once, and not when nothing changes", async () => {
    const audit = vi.fn(async () => {})
    const admin = createSignInSettingsAdmin({ audit, centralDb: memoryStore().store })
    expect(await admin.read()).toEqual({ dynamic_registration: true })
    await admin.update('fiddur', { dynamic_registration: true })
    expect(audit).not.toHaveBeenCalled()
    await admin.update('fiddur', { dynamic_registration: false })
    expect(audit).toHaveBeenCalledWith('fiddur', expect.stringContaining('off'), {
      dynamic_registration: false,
    })
  })
})
