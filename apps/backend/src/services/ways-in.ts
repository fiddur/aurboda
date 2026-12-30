import { httpError } from '../http-error.ts'
import { isSignedIn, type SessionAuth } from './bearer-user.ts'
import { keyedSerial } from './keyed-serial.ts'
import { withTimeout } from './with-timeout.ts'

/** How long a change waits for its turn before it gives up. */
export const WAYS_IN_WAIT_MS = 10_000

/** How long a change keeps the others waiting at most, also when it never ends. */
export const WAYS_IN_HOLD_MS = 60_000

export const WAYS_IN_BUSY_ERROR =
  'Another change to how you sign in is still being saved, so nothing was changed. Try again in a moment.'

/** The session may also have been replaced: by a password change in the same browser, which goes on with a new one. */
export const SIGNED_OUT_ERROR =
  'Your session was ended or replaced meanwhile, so nothing was changed. Try again; you may have to sign in first.'

/**
 * Lets the changes to how one account signs in run one after the other, so that each sees the result of the one
 * before it. Only within this process. A change must not ask for a turn itself: it would wait for its own end.
 */
export interface WaysIn {
  /** Runs `run` when no other change to how `username` signs in is running; a 503 when that takes too long. */
  change: <T>(username: string, run: () => Promise<T>) => Promise<T>
  /** The same for a request of a session: a 401 when that session was ended by the time its turn comes. */
  changeSignedIn: <T>(username: string, askingToken: string, run: () => Promise<T>) => Promise<T>
}

type TakeTurn = (username: string, task: () => Promise<void>) => Promise<void>

export const createWaysIn = ({
  auth,
  log = console,
}: {
  auth: SessionAuth
  log?: Pick<Console, 'error'>
}): WaysIn => {
  const turns: TakeTurn = keyedSerial()
  const signedInTurns: TakeTurn = keyedSerial()

  const inTurn = <T>(username: string, takeTurn: TakeTurn, run: () => Promise<T>): Promise<T> => {
    const { promise, reject, resolve } = Promise.withResolvers<T>()
    let gaveUp = false
    const waiting = setTimeout(() => {
      gaveUp = true
      reject(httpError(503, WAYS_IN_BUSY_ERROR))
    }, WAYS_IN_WAIT_MS)
    void takeTurn(username, async () => {
      if (gaveUp) return
      clearTimeout(waiting)
      const running = run()
      resolve(running)
      const settled = running.then(
        () => undefined,
        () => undefined,
      )
      await withTimeout(settled, WAYS_IN_HOLD_MS).catch(() =>
        log.error(
          `⚠️ A change to how ${username} signs in is not done after a minute: the next one may start`,
        ),
      )
    })
    return promise
  }

  return {
    change: (username, run) => inTurn(username, turns, run),

    changeSignedIn: (username, askingToken, run) =>
      inTurn(
        username,
        // Requests of a session are not rate limited, so they wait among themselves and only the first of them
        // stands in the account's queue: a reset by email is next in line, however many of them wait.
        (key, task) => signedInTurns(key, () => turns(key, task)),
        async () => {
          if (!isSignedIn(auth, askingToken)) throw httpError(401, SIGNED_OUT_ERROR)
          return run()
        },
      ),
  }
}
