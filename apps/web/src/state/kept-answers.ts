export interface KeptAnswer {
  data: unknown
  /** When the server gave it, ms since the epoch. */
  saved_at: number
}

interface KeptRow extends KeptAnswer {
  user: string
  key: string
  /** The length of the data's JSON. */
  size: number
  shape: number
}

/**
 * A kept answer is what a query function returned, and may be read by a newer version of the app. Raise this when a
 * query function's result changes shape: answers of any other shape are not read.
 */
export const KEPT_SHAPE = 1

export const DATABASE = 'aurboda-kept'
const STORE = 'answers'
const BY_AGE = 'age'

const DAY_MS = 24 * 60 * 60_000
export const FLUSH_AFTER_MS = 1_000
export const MAX_ANSWER_SIZE = 3_000_000
export const MAX_AGE_MS = 60 * DAY_MS
export const MAX_ANSWERS = 1_000
export const MAX_TOTAL_SIZE = 50_000_000

export interface KeptAnswersDeps {
  factory?: () => IDBFactory
  now: () => number
  /** Whose answers may be kept now; undefined when nobody is signed in. */
  user: () => string | undefined
}

/**
 * The answers the browser keeps of an account, for when the server cannot be reached. Everything is best effort:
 * without a database that works, reads find nothing and writes do nothing.
 */
export interface KeptAnswers {
  read: (user: string, key: string) => Promise<KeptAnswer | undefined>
  /** Deletes one answer, also where it is still queued. A read after it finds nothing. */
  remove: (user: string, key: string) => Promise<void>
  /** Queues an answer; the last one for a key wins, and it is written about a second later. */
  write: (user: string, key: string, data: unknown) => void
  /** Writes what is queued. */
  flush: () => Promise<void>
  /** Drops what is queued. */
  drop: () => void
  /** Deletes what is not `user`'s, what is too old, and the oldest beyond the limits. */
  tidy: (user: string) => Promise<void>
  /** Deletes everything. */
  forget: () => Promise<void>
}

const answerTo = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

const settled = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })

const openDatabase = (factory: IDBFactory): Promise<IDBDatabase> => {
  const request = factory.open(DATABASE, 1)
  request.onupgradeneeded = () => {
    const store = request.result.createObjectStore(STORE, { keyPath: ['user', 'key'] })
    store.createIndex(BY_AGE, ['saved_at', 'size'])
  }
  return answerTo(request)
}

const sizeOf = (data: unknown): number => {
  try {
    return JSON.stringify(data)?.length ?? Infinity
  } catch {
    return Infinity
  }
}

const put = (store: IDBObjectStore, row: KeptRow): void => {
  try {
    store.put(row)
  } catch {
    // Not a value a database can hold.
  }
}

export const createKeptAnswers = ({
  factory = () => indexedDB,
  now,
  user: currentUser,
}: KeptAnswersDeps): KeptAnswers => {
  const queue = new Map<string, Omit<KeptRow, 'shape' | 'size'>>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let connection: Promise<IDBDatabase> | undefined

  const connect = (): Promise<IDBDatabase> => {
    if (connection) return connection
    const opening = openDatabase(factory())
    const letGo = () => {
      if (connection === opening) connection = undefined
    }
    connection = opening
    opening.then((db) => {
      // Someone else deletes the database: another tab that signs out, or the Android app.
      db.onversionchange = () => {
        letGo()
        db.close()
      }
      db.onclose = letGo
    }, letGo)
    return opening
  }

  const attempt = async <T>(run: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await run()
    } catch {
      return undefined
    }
  }

  const stopTimer = () => {
    clearTimeout(timer)
    timer = undefined
  }

  const drop = () => {
    stopTimer()
    queue.clear()
  }

  const flush = async (): Promise<void> => {
    stopTimer()
    if (queue.size === 0) return
    const rows = [...queue.values()]
      .map((row): KeptRow => ({ ...row, shape: KEPT_SHAPE, size: sizeOf(row.data) }))
      .filter((row) => row.size <= MAX_ANSWER_SIZE)
    queue.clear()
    await attempt(async () => {
      const db = await connect()
      // Looked up here, with nothing to wait for before the write: a sign-out deletes what is written until then.
      const user = currentUser()
      const own = rows.filter((row) => row.user === user)
      if (own.length === 0) return
      const transaction = db.transaction(STORE, 'readwrite')
      const store = transaction.objectStore(STORE)
      for (const row of own) put(store, row)
      await settled(transaction)
    })
  }

  const removeIf = (user: string, key: string, unwanted: (row: KeptRow) => boolean) =>
    attempt(async () => {
      const db = await connect()
      const transaction = db.transaction(STORE, 'readwrite')
      const store = transaction.objectStore(STORE)
      const found = store.get([user, key])
      found.onsuccess = () => {
        if (found.result && unwanted(found.result as KeptRow)) store.delete([user, key])
      }
      await settled(transaction)
    })

  return {
    drop,
    flush,
    forget: async () => {
      drop()
      const open = connection
      connection = undefined
      await attempt(async () => {
        void open?.then(
          (db) => db.close(),
          () => undefined,
        )
        await answerTo(factory().deleteDatabase(DATABASE))
      })
    },
    read: async (user, key) => {
      const queued = queue.get(JSON.stringify([user, key]))
      if (queued) return { data: queued.data, saved_at: queued.saved_at }
      const row = await attempt(async () => {
        const db = await connect()
        return (await answerTo(db.transaction(STORE).objectStore(STORE).get([user, key]))) as
          | KeptRow
          | undefined
      })
      if (!row) return undefined
      if (row.shape !== KEPT_SHAPE) {
        void removeIf(user, key, ({ shape }) => shape !== KEPT_SHAPE)
        return undefined
      }
      return { data: row.data, saved_at: row.saved_at }
    },
    remove: async (user, key) => {
      queue.delete(JSON.stringify([user, key]))
      await removeIf(user, key, () => true)
    },
    tidy: async (user) => {
      await attempt(async () => {
        const db = await connect()
        if (currentUser() !== user) return
        const transaction = db.transaction(STORE, 'readwrite')
        const store = transaction.objectStore(STORE)
        const oldest = now() - MAX_AGE_MS
        let count = 0
        let total = 0
        // Keys only, newest first: the data itself is never loaded.
        const walk = store.index(BY_AGE).openKeyCursor(null, 'prev')
        walk.onsuccess = () => {
          const cursor = walk.result
          if (!cursor) return
          const [savedAt, size] = cursor.key as [number, number]
          const [owner] = cursor.primaryKey as [string, string]
          const own = owner === user
          const fits = own && savedAt >= oldest && count < MAX_ANSWERS && total + size <= MAX_TOTAL_SIZE
          if (fits) {
            count += 1
            total += size
          } else {
            store.delete(cursor.primaryKey)
          }
          cursor.continue()
        }
        await settled(transaction)
      })
    },
    write: (user, key, data) => {
      queue.set(JSON.stringify([user, key]), { data, key, saved_at: now(), user })
      timer ??= setTimeout(() => void flush(), FLUSH_AFTER_MS)
    },
  }
}
