import { expect, test, vi } from 'vitest'

import { checkPasswordPrompt } from './password-prompt-check.ts'

const run = async (asks: () => Promise<boolean>, users: string[] = ['alice', 'bob']) => {
  const log = { error: vi.fn(), warn: vi.fn() }
  const asksForPassword = vi.fn(asks)
  await checkPasswordPrompt({ asksForPassword, listUsers: async () => users, log, serviceRole: 'svc' })
  return { asksForPassword, log }
}

test('says nothing when Postgres asks for the password', async () => {
  const { asksForPassword, log } = await run(async () => true)
  expect(asksForPassword.mock.calls).toEqual([['alice', 'aurboda_alice']])
  expect(log.error).not.toHaveBeenCalled()
  expect(log.warn).not.toHaveBeenCalled()
})

test('names pg_hba.conf when Postgres lets the account in unasked', async () => {
  const { log } = await run(async () => false)
  expect(log.error).toHaveBeenCalledWith(expect.stringMatching(/"alice".*pg_hba\.conf/))
})

test('asks about the service role while there is no account', async () => {
  const { asksForPassword } = await run(async () => false, [])
  expect(asksForPassword.mock.calls).toEqual([['svc', 'postgres']])
})

test('a check that fails is a warning, and does not reject', async () => {
  const { log } = await run(async () => {
    throw new Error('timeout expired')
  })
  expect(log.warn).toHaveBeenCalled()
  expect(log.error).not.toHaveBeenCalled()
})
