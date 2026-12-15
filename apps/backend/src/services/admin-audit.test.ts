import { describe, expect, test, vi } from 'vitest'

import { createAdminAudit } from './admin-audit.ts'

describe('createAdminAudit', () => {
  test('writes the entry to every admin except the excluded one', async () => {
    const write = vi.fn(async () => {})
    const audit = createAdminAudit({ getAdmins: async () => ['root', 'ada', 'bob'], write })
    await audit('warn', 'auth', 'Something', { provider_id: 'p1' }, { exclude: 'ada' })
    expect(write.mock.calls).toEqual([
      ['root', 'warn', 'auth', 'Something', { provider_id: 'p1' }],
      ['bob', 'warn', 'auth', 'Something', { provider_id: 'p1' }],
    ])
  })

  test('logs and resolves when the admins cannot be listed', async () => {
    const write = vi.fn(async () => {})
    const logError = vi.fn()
    const audit = createAdminAudit({
      getAdmins: async () => {
        throw new Error('db down')
      },
      logError,
      write,
    })
    await expect(audit('error', 'auth', 'Something')).resolves.toBeUndefined()
    expect(write).not.toHaveBeenCalled()
    expect(logError).toHaveBeenCalled()
  })

  test('writes nothing without admins', async () => {
    const write = vi.fn(async () => {})
    await createAdminAudit({ getAdmins: async () => [], write })('warn', 'auth', 'Something')
    expect(write).not.toHaveBeenCalled()
  })

  test('a write that fails for one admin does not stop the others', async () => {
    const logError = vi.fn()
    const written: string[] = []
    const audit = createAdminAudit({
      getAdmins: async () => ['root', 'bob'],
      logError,
      write: async (admin) => {
        if (admin === 'root') throw new Error('gone')
        written.push(admin)
      },
    })
    await expect(audit('warn', 'auth', 'Something')).resolves.toBeUndefined()
    expect(written).toEqual(['bob'])
    expect(logError).toHaveBeenCalledTimes(1)
  })
})
