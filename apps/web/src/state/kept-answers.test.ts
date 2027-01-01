import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createKeptAnswers,
  DATABASE,
  FLUSH_AFTER_MS,
  KEPT_SHAPE,
  MAX_AGE_MS,
  MAX_ANSWER_SIZE,
  MAX_ANSWERS,
  MAX_TOTAL_SIZE,
} from './kept-answers'

const setup = (factory = new IDBFactory()) => {
  const state: { now: number; user: string | undefined } = { now: 1_000_000_000_000, user: 'alice' }
  const open = () =>
    createKeptAnswers({ factory: () => factory, now: () => state.now, user: () => state.user })
  const save = async (user: string, key: string, data: unknown) => {
    const before = state.user
    state.user = user
    answers.write(user, key, data)
    await answers.flush()
    state.user = before
  }
  const answers = open()
  return { answers, factory, open, save, state }
}

const data = async (answer: Promise<{ data: unknown } | undefined>) => (await answer)?.data

describe('createKeptAnswers', () => {
  it('gives back what was kept, dates as dates, with when it was given, also to the next page', async () => {
    const { answers, open, state } = setup()
    const day = { at: new Date('2026-12-30T10:00:00Z'), values: [1, null, undefined] }
    answers.write('alice', 'day', day)
    const { now } = state
    state.now += 500
    await answers.flush()
    expect(await open().read('alice', 'day')).toEqual({ data: day, saved_at: now })
  })

  it('writes about a second later, the last answer for each key', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { answers, open } = setup()
    answers.write('alice', 'a', 1)
    answers.write('alice', 'a', 2)
    expect(await data(open().read('alice', 'a'))).toBeUndefined()
    vi.advanceTimersByTime(FLUSH_AFTER_MS)
    vi.useRealTimers()
    await vi.waitFor(async () => expect(await data(open().read('alice', 'a'))).toBe(2))
  })

  it('finds what is still queued', async () => {
    const { answers } = setup()
    answers.write('alice', 'a', 1)
    expect(await data(answers.read('alice', 'a'))).toBe(1)
    expect(await answers.read('bob', 'a')).toBeUndefined()
  })

  it('keeps accounts apart', async () => {
    const { answers, save } = setup()
    await save('alice', 'settings', 'hers')
    await save('bob', 'settings', 'his')
    expect(await data(answers.read('alice', 'settings'))).toBe('hers')
    expect(await data(answers.read('bob', 'settings'))).toBe('his')
    expect(await answers.read('carol', 'settings')).toBeUndefined()
  })

  it.each<[string, string | undefined]>([
    ['another account', 'bob'],
    ['nobody', undefined],
  ])('writes nothing of an account that has given way to %s', async (_case, next) => {
    const { answers, open, state } = setup()
    answers.write('alice', 'a', 1)
    state.user = next
    await answers.flush()
    expect(await open().read('alice', 'a')).toBeUndefined()
  })

  it('writes nothing that was dropped', async () => {
    const { answers, open } = setup()
    answers.write('alice', 'a', 1)
    answers.drop()
    await answers.flush()
    expect(await open().read('alice', 'a')).toBeUndefined()
  })

  it('leaves out what is too large and what a database cannot hold, and writes the rest', async () => {
    const { answers, open } = setup()
    answers.write('alice', 'large', 'x'.repeat(MAX_ANSWER_SIZE))
    answers.write('alice', 'function', { run: () => 1 })
    answers.write('alice', 'small', 'x')
    await answers.flush()
    const next = open()
    expect(await next.read('alice', 'large')).toBeUndefined()
    expect(await next.read('alice', 'function')).toBeUndefined()
    expect(await data(next.read('alice', 'small'))).toBe('x')
  })

  it('leaves an older copy when the new answer is too large', async () => {
    const { answers, save } = setup()
    await save('alice', 'a', 'old')
    await save('alice', 'a', 'x'.repeat(MAX_ANSWER_SIZE))
    expect(await data(answers.read('alice', 'a'))).toBe('old')
  })
})

describe('the shape of an answer', () => {
  const rows = async (factory: IDBFactory, change?: (store: IDBObjectStore) => void) => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = factory.open(DATABASE)
      request.onsuccess = () => resolve(request.result)
    })
    const store = db.transaction('answers', 'readwrite').objectStore('answers')
    change?.(store)
    const all = store.getAll()
    await new Promise<void>((resolve) => (store.transaction.oncomplete = () => resolve()))
    db.close()
    return all.result as { key: string; shape?: number }[]
  }

  it.each([undefined, KEPT_SHAPE - 1, KEPT_SHAPE + 1])(
    'is not read and goes when it is %s',
    async (shape) => {
      const { answers, factory, open, save } = setup()
      await save('alice', 'a', 1)
      await save('alice', 'b', 2)
      await rows(factory, (store) =>
        store.put({ data: 1, key: 'a', saved_at: 1, shape, size: 1, user: 'alice' }),
      )
      expect(await open().read('alice', 'a')).toBeUndefined()
      await vi.waitFor(async () => expect((await rows(factory)).map(({ key }) => key)).toEqual(['b']))
      expect(await data(answers.read('alice', 'b'))).toBe(2)
    },
  )
})

describe('remove', () => {
  it('deletes one answer, also a queued one, before a read that follows at once', async () => {
    const { answers, save } = setup()
    await save('alice', 'a', 1)
    await save('alice', 'b', 2)
    answers.write('alice', 'a', 3)
    void answers.remove('alice', 'a')
    expect(await answers.read('alice', 'a')).toBeUndefined()
    await answers.flush()
    expect(await answers.read('alice', 'a')).toBeUndefined()
    expect(await data(answers.read('alice', 'b'))).toBe(2)
  })
})

describe('tidy', () => {
  it("deletes other accounts' answers and what is too old", async () => {
    const { answers, save, state } = setup()
    await save('alice', 'old', 1)
    state.now += MAX_AGE_MS + 1
    await save('alice', 'new', 2)
    await save('bob', 'new', 3)
    await answers.tidy('alice')
    expect(await answers.read('alice', 'old')).toBeUndefined()
    expect(await answers.read('bob', 'new')).toBeUndefined()
    expect(await data(answers.read('alice', 'new'))).toBe(2)
  })

  it('deletes the oldest beyond so many', async () => {
    const { answers, state } = setup()
    for (let i = 0; i < MAX_ANSWERS + 2; i += 1) {
      state.now += 1
      answers.write('alice', `a${i}`, i)
    }
    await answers.flush()
    await answers.tidy('alice')
    expect(await answers.read('alice', 'a1')).toBeUndefined()
    expect(await data(answers.read('alice', 'a2'))).toBe(2)
    expect(await data(answers.read('alice', `a${MAX_ANSWERS + 1}`))).toBe(MAX_ANSWERS + 1)
  })

  it('deletes the oldest beyond so much', async () => {
    const { answers, save, state } = setup()
    const large = 'x'.repeat(MAX_ANSWER_SIZE - 2)
    const fit = Math.floor(MAX_TOTAL_SIZE / MAX_ANSWER_SIZE)
    for (let i = 0; i <= fit; i += 1) {
      state.now += 1
      await save('alice', `a${i}`, large)
    }
    await answers.tidy('alice')
    expect(await answers.read('alice', 'a0')).toBeUndefined()
    expect(await answers.read('alice', 'a1')).toBeDefined()
  })

  it('touches nothing once the account has changed', async () => {
    const { answers, save, state } = setup()
    await save('bob', 'a', 1)
    state.user = 'bob'
    await answers.tidy('alice')
    expect(await data(answers.read('bob', 'a'))).toBe(1)
  })
})

describe('forget', () => {
  it('deletes the database and what is queued, and works on after', async () => {
    const { answers, factory, save } = setup()
    await save('alice', 'a', 1)
    answers.write('alice', 'b', 2)
    await answers.forget()
    expect(await factory.databases()).toEqual([])
    expect(await answers.read('alice', 'a')).toBeUndefined()
    expect(await answers.read('alice', 'b')).toBeUndefined()
    await save('alice', 'c', 3)
    expect(await data(answers.read('alice', 'c'))).toBe(3)
  })

  it('leaves nothing of a write under way as the account signs out', async () => {
    const { answers, open, save, state } = setup()
    await save('alice', 'a', 1)
    answers.write('alice', 'b', 2)
    const writing = answers.flush()
    state.user = undefined
    await Promise.all([writing, answers.forget()])
    expect(await open().read('alice', 'a')).toBeUndefined()
    expect(await open().read('alice', 'b')).toBeUndefined()
  })

  it('gets through while another tab has the database open, which then goes on', async () => {
    const { answers, open, save } = setup()
    await save('alice', 'a', 1)
    const other = open()
    expect(await data(other.read('alice', 'a'))).toBe(1)
    await answers.forget()
    expect(await other.read('alice', 'a')).toBeUndefined()
    other.write('alice', 'b', 2)
    await other.flush()
    expect(await data(other.read('alice', 'b'))).toBe(2)
  })
})

describe('without a database that works', () => {
  const broken: [string, () => IDBFactory][] = [
    [
      'no database at all',
      () => {
        throw new ReferenceError('indexedDB is not defined')
      },
    ],
    [
      'one that does not open',
      () => {
        const factory = new IDBFactory()
        vi.spyOn(factory, 'open').mockImplementation(() => {
          throw new DOMException('A private window', 'SecurityError')
        })
        return factory
      },
    ],
  ]

  let errors: unknown[] = []
  const onError = (error: unknown) => void errors.push(error)
  beforeEach(() => {
    errors = []
    process.on('unhandledRejection', onError)
  })
  afterEach(() => void process.off('unhandledRejection', onError))

  it.each(broken)('finds and does nothing with %s', async (_case, factory) => {
    const answers = createKeptAnswers({ factory, now: () => 1, user: () => 'alice' })
    answers.write('alice', 'a', 1)
    await answers.flush()
    expect(await answers.read('alice', 'a')).toBeUndefined()
    await answers.tidy('alice')
    await answers.forget()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(errors).toEqual([])
  })

  it('tries again after a failure', async () => {
    const factory = new IDBFactory()
    const open = vi.spyOn(factory, 'open').mockImplementationOnce(() => {
      throw new DOMException('Not now', 'UnknownError')
    })
    const answers = createKeptAnswers({ factory: () => factory, now: () => 1, user: () => 'alice' })
    expect(await answers.read('alice', 'a')).toBeUndefined()
    answers.write('alice', 'a', 1)
    await answers.flush()
    expect(await data(answers.read('alice', 'a'))).toBe(1)
    expect(open).toHaveBeenCalledWith(DATABASE, 1)
  })
})
