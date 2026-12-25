import { keyedSerial } from '../keyed-serial.ts'

/** Files of one account waiting or running at once; a waiting one holds its content, so this bounds the memory. */
export const MAX_ARCHIVE_FILES_IN_TURN = 8

/** `keyedSerial` holding at most `max` tasks per user, the running one included; null when that many are held. */
export const createUserTurns = (max: number = MAX_ARCHIVE_FILES_IN_TURN) => {
  const serially = keyedSerial()
  const held = new Map<string, number>()

  const release = (user: string) => {
    const left = (held.get(user) ?? 0) - 1
    if (left > 0) held.set(user, left)
    else held.delete(user)
  }

  return <T>(user: string, task: () => Promise<T>): Promise<T> | null => {
    const count = held.get(user) ?? 0
    if (count >= max) return null
    held.set(user, count + 1)
    return serially(user, task).finally(() => release(user))
  }
}
