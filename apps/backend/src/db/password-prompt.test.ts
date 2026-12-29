import { type AddressInfo, createServer, type Server, type Socket } from 'node:net'
import { afterEach, expect, test, vi } from 'vitest'

import {
  asksForPassword,
  isInvalidPasswordError,
  loginToUserDb,
  PASSWORD_NOT_CHECKED_ERROR,
} from './index.ts'

const message = (type: string, ...parts: (string | number)[]): Buffer => {
  const body = Buffer.concat(
    parts.map((part) => {
      if (typeof part === 'string') return Buffer.from(`${part}\0`)
      const int = Buffer.alloc(4)
      int.writeInt32BE(part)
      return int
    }),
  )
  const length = Buffer.alloc(4)
  length.writeInt32BE(body.length + 4)
  return Buffer.concat([Buffer.from(type), length, body])
}

const LET_IN = Buffer.concat([message('R', 0), Buffer.from([0x5a, 0, 0, 0, 5, 0x49])])
const KERBEROS = message('R', 7)
const SHUTTING_DOWN = message('E', 'SFATAL', 'C57P01', 'Mterminating connection', '')

let server: Server | undefined

/** A Postgres that answers the startup message with `answer`, then whatever `after` does. */
const startServer = async (answer: Buffer, after: (socket: Socket) => void = () => {}) => {
  server = createServer((socket) => {
    socket.on('error', () => {})
    socket.once('data', () => {
      socket.write(answer)
      after(socket)
    })
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('PGHOST', '127.0.0.1')
  vi.stubEnv('PGPORT', String((server.address() as AddressInfo).port))
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  server?.close()
})

const attempts = {
  asksForPassword: () => asksForPassword('alice', 'aurboda_alice'),
  loginToUserDb: () => loginToUserDb('alice', 'secret'),
}

test.each(Object.entries(attempts))(
  '%s fails, and does not throw past its caller, when the server asks for Kerberos',
  async (_name, attempt) => {
    await startServer(KERBEROS)
    const error = await attempt().then(
      () => null,
      (reason: unknown) => reason,
    )
    expect(error).toMatchObject({ message: expect.stringContaining('message type 7') })
    expect(isInvalidPasswordError(error)).toBe(false)
  },
)

test('a server that shuts down right after letting the user in is no stray error', async () => {
  await startServer(Buffer.concat([LET_IN, SHUTTING_DOWN]), (socket) => socket.end())
  await expect(attempts.loginToUserDb()).rejects.toThrow(PASSWORD_NOT_CHECKED_ERROR)
  expect(await attempts.asksForPassword()).toBe(false)
})

test('leaves no timer running', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await startServer(LET_IN)
  await attempts.asksForPassword()
  expect(vi.getTimerCount()).toBe(0)
})

test('a server that never closes the connection is given up on', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const goodbye = Promise.withResolvers<void>()
  await startServer(LET_IN, (socket) => {
    socket.on('data', () => goodbye.resolve())
    socket.allowHalfOpen = true
  })
  const answer = attempts.asksForPassword()
  await goodbye.promise
  await vi.advanceTimersByTimeAsync(60_000)
  expect(await answer).toBe(false)
})
