import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { spawnSync } from 'node:child_process'
import { Client } from 'pg'
import format from 'pg-format'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'

import {
  asksForPassword,
  isInvalidPasswordError,
  loginToUserDb,
  PASSWORD_NOT_CHECKED_ERROR,
  userDbName,
} from './index.ts'

const CHECKED = 'checked_user'
const TRUSTED = 'trusted_user'

let container: StartedPostgreSqlContainer

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgis/postgis:16-3.4-alpine')
    .withEnvironment({ POSTGRES_HOST_AUTH_METHOD: 'trust' })
    .start()
  const { exitCode, output } = await container.exec([
    'sh',
    '-c',
    `sed -i '1i host all ${CHECKED} all scram-sha-256' "$PGDATA/pg_hba.conf"`,
  ])
  expect(exitCode, output).toBe(0)
  const admin = new Client({ connectionString: container.getConnectionUri() })
  await admin.connect()
  for (const user of [CHECKED, TRUSTED]) {
    await admin.query(format('CREATE USER %I WITH PASSWORD %L', user, 'right'))
    await admin.query(format('CREATE DATABASE %I OWNER %I', userDbName(user), user))
  }
  await admin.query('SELECT pg_reload_conf()')
  await admin.end()
  vi.stubEnv('PGHOST', container.getHost())
  vi.stubEnv('PGPORT', String(container.getPort()))
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await container?.stop()
})

const loginError = (user: string, password: string) =>
  loginToUserDb(user, password).then(
    () => null,
    (error: unknown) => error,
  )

const failedSignInsLogged = () => {
  const { stderr, stdout } = spawnSync('docker', ['logs', container.getId()], { encoding: 'utf8' })
  return `${stdout}${stderr}`.split('FATAL').length - 1
}

describe('a server that lets a role in without asking for its password', () => {
  test.each(['right', 'wrong'])(
    'refuses the %s password, as a fault and not as a wrong password',
    async (password) => {
      const error = await loginError(TRUSTED, password)
      expect(error).toMatchObject({ message: PASSWORD_NOT_CHECKED_ERROR, status: 503 })
      expect(error).toHaveProperty('cause', expect.stringContaining('pg_hba.conf'))
      expect(isInvalidPasswordError(error)).toBe(false)
    },
  )

  test('still checks the password of a role it does ask', async () => {
    expect(await loginError(CHECKED, 'right')).toBeNull()
    expect(isInvalidPasswordError(await loginError(CHECKED, 'wrong'))).toBe(true)
  })
})

test('asksForPassword tells the two apart and leaves no failed sign-in in the server log', async () => {
  const before = failedSignInsLogged()
  expect(await asksForPassword(TRUSTED, userDbName(TRUSTED))).toBe(false)
  expect(await asksForPassword(CHECKED, userDbName(CHECKED))).toBe(true)
  await loginError(CHECKED, 'wrong')
  await vi.waitFor(() => expect(failedSignInsLogged()).toBe(before + 1))
})
