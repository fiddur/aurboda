import { describe, expect, test, vi } from 'vitest'

import type { AccountEmailResult } from './email.ts'

import { createWayInNotifier, type WayInChange } from './way-in-notices.ts'

const setup = (sendAccountEmail: () => Promise<AccountEmailResult> = async () => 'sent') => {
  const audit = vi.fn(async () => {})
  const mailer = {
    sendAccountEmail: vi.fn<(...args: unknown[]) => Promise<AccountEmailResult>>(sendAccountEmail),
  }
  const log = { error: vi.fn() }
  return { audit, log, mailer, notify: createWayInNotifier({ audit, log, mailer }) }
}

describe('way in notices', () => {
  const added: [WayInChange, string, string][] = [
    ['passkey_added', 'Passkey added', 'A passkey was added to your Aurboda account'],
    ['provider_linked', 'Sign-in provider linked', 'A sign-in provider was linked to your Aurboda account'],
  ]

  test.each(added)('%s is recorded and mailed, the name only recorded', async (change, message, subject) => {
    const { audit, mailer, notify } = setup()
    await notify('alice', change, 'evil.example')
    expect(audit.mock.calls).toEqual([['alice', message, { name: 'evil.example' }]])
    expect(mailer.sendAccountEmail.mock.calls).toEqual([
      ['alice', expect.objectContaining({ subject }), 'recovery_notice'],
    ])
    expect(JSON.stringify(mailer.sendAccountEmail.mock.calls)).not.toContain('evil.example')
  })

  const removed: [WayInChange, string][] = [
    ['passkey_deleted', 'Passkey deleted'],
    ['provider_unlinked', 'Sign-in provider unlinked'],
  ]

  test.each(removed)('%s is recorded, without a mail', async (change, message) => {
    const { audit, mailer, notify } = setup()
    await notify('alice', change, null)
    expect(audit.mock.calls).toEqual([['alice', message, undefined]])
    expect(mailer.sendAccountEmail).not.toHaveBeenCalled()
  })

  test('does not wait for the mail, and a mail that fails is only logged', async () => {
    const mail = Promise.withResolvers<AccountEmailResult>()
    const { audit, log, notify } = setup(() => mail.promise)
    await notify('alice', 'passkey_added')
    expect(audit).toHaveBeenCalledTimes(1)
    mail.reject(new Error('smtp down'))
    await vi.waitFor(() => expect(log.error).toHaveBeenCalledTimes(1))
  })
})
