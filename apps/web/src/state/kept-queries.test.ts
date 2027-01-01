import { signal } from '@preact/signals'
import { InfiniteQueryObserver, type QueryKey, QueryClient, QueryObserver } from '@tanstack/react-query'
import { AxiosError, AxiosHeaders } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { KeptAnswer } from './kept-answers'

import { createKeptQueries, keptKey, NOT_KEPT, SILENCE_MS } from './kept-queries'
import { isUnreachable } from './server-reach'

vi.mock('../config', () => ({ API_URL: 'http://api.test' }))

const NOW = new Date('2026-12-30T12:00:00Z').getTime()
const HOUR = 60 * 60_000

const noAnswer = () => new AxiosError('Network Error', 'ERR_NETWORK')
const status = (code: number) =>
  new AxiosError('Request failed', 'ERR', undefined, undefined, {
    config: { headers: new AxiosHeaders() },
    data: { error: 'No', success: false },
    headers: {},
    status: code,
    statusText: '',
  })

/** A server that answers with a counter, or is away. */
const setup = () => {
  const store = new Map<string, KeptAnswer>()
  const state: { away: boolean; user: string | undefined } = { away: false, user: 'alice' }
  const reachable = signal(true)
  const listeners = new Set<() => void>()
  const at = (user: string, key: string) => `${user} ${key}`

  const answers = {
    read: vi.fn(async (user: string, key: string) => store.get(at(user, key))),
    remove: vi.fn(async (user: string, key: string) => void store.delete(at(user, key))),
    write: vi.fn((user: string, key: string, data: unknown) => {
      store.set(at(user, key), { data, saved_at: Date.now() })
    }),
  }
  const back = () => {
    state.away = false
    reachable.value = true
    for (const listener of listeners) listener()
  }
  const check = vi.fn(async () => {
    if (state.away) reachable.value = false
    else if (!reachable.value) back()
    return reachable.value
  })
  const reach = {
    check,
    onBack: (listener: () => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    reachable,
  }

  const kept = createKeptQueries({ answers, reach, user: () => state.user })
  const newClient = () => {
    const client = new QueryClient({
      defaultOptions: {
        mutations: { networkMode: 'always' },
        queries: {
          networkMode: 'always',
          persister: kept.persister,
          retry: (failures, error) => failures < 2 && (reachable.value || !isUnreachable(error)),
          retryDelay: 1,
          staleTime: 5 * 60_000,
        },
      },
    })
    stops.push(kept.follow(client), () => client.clear())
    return client
  }

  let count = 0
  const ask = vi.fn(async () => {
    if (state.away) throw noAnswer()
    count += 1
    return `answer ${count}`
  })
  const keep = (queryKey: QueryKey, data: unknown, savedAt = NOW - HOUR) =>
    store.set(at('alice', keptKey({ meta: undefined, queryKey })!), { data, saved_at: savedAt })
  const goAway = () => {
    state.away = true
  }

  return {
    answers,
    ask,
    back,
    check,
    client: newClient(),
    goAway,
    keep,
    kept,
    newClient,
    reachable,
    state,
    store,
  }
}

type Setup = ReturnType<typeof setup>

const stops: (() => void)[] = []
beforeEach(() => void vi.useFakeTimers({ now: NOW }))
afterEach(() => {
  stops.splice(0).forEach((stop) => stop())
  vi.useRealTimers()
})

const settle = () => vi.advanceTimersByTimeAsync(20)

const KEY = ['things']
const open = (client: QueryClient, options: Partial<ConstructorParameters<typeof QueryObserver>[1]> = {}) => {
  const observer = new QueryObserver(client, { queryKey: KEY, ...options })
  const seen: unknown[] = []
  const stop = observer.subscribe(({ data, status: is }) => seen.push(data ?? is))
  stops.push(stop)
  return { observer, result: () => observer.getCurrentResult(), seen, stop }
}

describe('the server answers', () => {
  it('shows its answer, never a kept one first, and keeps it', async () => {
    const { answers, ask, client, keep, kept, store } = setup()
    keep(KEY, 'old')
    const page = open(client, { queryFn: ask })
    await settle()
    expect(page.result().data).toBe('answer 1')
    expect(page.seen).not.toContain('old')
    expect(answers.read).not.toHaveBeenCalled()
    expect(store.get('alice ["things"]')).toEqual({ data: 'answer 1', saved_at: NOW })
    expect(kept.shownFrom.value.size).toBe(0)
  })

  it.each([401, 404, 500])('shows its %i, not a kept copy', async (code) => {
    const { answers, client, keep } = setup()
    keep(KEY, 'old')
    const queryFn = vi.fn(() => Promise.reject(status(code)))
    const page = open(client, { queryFn })
    await settle()
    expect(page.result().status).toBe('error')
    expect(page.result().data).toBeUndefined()
    expect(queryFn).toHaveBeenCalledTimes(3)
    expect(answers.read).not.toHaveBeenCalled()
  })

  describe('a change that a page makes', () => {
    const KEPT = 'alice ["things"]'
    const changing = async (mutationFn: () => Promise<unknown>, options: object = {}) => {
      const all = setup()
      const page = open(all.client, { queryFn: all.ask })
      await settle()
      await vi.advanceTimersByTimeAsync(HOUR)
      const change = () =>
        all.client
          .getMutationCache()
          .build(all.client, { mutationFn, ...options })
          .execute(undefined)
          .catch(() => undefined)
      return { ...all, change, page }
    }
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

    it('is kept once the server has saved it, and not before', async () => {
      const { change, client, store } = await changing(() => wait(500))
      client.setQueryData(KEY, 'hoped for')
      void change()
      await settle()
      expect(store.get(KEPT)?.data).toBe('answer 1')
      await vi.advanceTimersByTimeAsync(500)
      expect(store.get(KEPT)?.data).toBe('hoped for')
    })

    it.each([100, 5_000])('keeps the answer to a save that took %i ms', async (ms) => {
      const { change, client, store } = await changing(() => wait(ms), {
        onSuccess: () => void client.setQueryData(KEY, 'saved'),
      })
      void change()
      await vi.advanceTimersByTimeAsync(ms + 10)
      expect(store.get(KEPT)?.data).toBe('saved')
    })

    it('is not kept when it fails', async () => {
      const { change, client, store } = await changing(() => Promise.reject(noAnswer()))
      client.setQueryData(KEY, 'hoped for')
      await change()
      await settle()
      expect(store.get(KEPT)?.data).toBe('answer 1')
    })

    it.each([100, 5_000])('leaves the copy as old as it is when it fails after %i ms', async (ms) => {
      const saved = { rows: ['saved'] }
      const { change, client, goAway, page, store } = await changing(
        () => wait(ms).then(() => Promise.reject(noAnswer())),
        {
          onError: (_error: unknown, _change: unknown, before: unknown) =>
            void client.setQueryData(KEY, before),
          onMutate: () => {
            const before = client.getQueryData(KEY)
            client.setQueryData(KEY, { rows: ['hoped for'] })
            return before
          },
        },
      )
      client.setQueryData(KEY, saved)
      await settle()
      const kept = store.get(KEPT)
      expect(kept).toMatchObject({ data: saved, saved_at: NOW + HOUR + 20 })

      await vi.advanceTimersByTimeAsync(HOUR)
      void change()
      await vi.advanceTimersByTimeAsync(ms + 10)
      expect(client.getQueryData(KEY)).toEqual(saved)
      expect(store.get(KEPT)).toEqual(kept)
      goAway()
      await client.refetchQueries({ queryKey: KEY })
      expect(page.result()).toMatchObject({ data: saved, dataUpdatedAt: kept!.saved_at })
    })

    it('keeps the answer to a save outside of TanStack Query', async () => {
      const { client, store } = await changing(() => Promise.resolve())
      client.setQueryData(KEY, 'saved')
      await settle()
      expect(store.get(KEPT)).toEqual({ data: 'saved', saved_at: NOW + HOUR + 20 })
    })

    it('is not kept for the next account, nor under a key that is never kept', async () => {
      const { answers, client, state } = await changing(() => Promise.resolve())
      answers.write.mockClear()
      client.setQueryData(['apiTokens'], 'secret')
      client.setQueryData(KEY, 'saved')
      state.user = 'bob'
      await settle()
      expect(answers.write).not.toHaveBeenCalled()
    })
  })

  it('does not keep the late answer to a request that another has replaced', async () => {
    const { client, store } = setup()
    const answers: ((data: string) => void)[] = []
    const queryFn = () => new Promise<string>((resolve) => answers.push(resolve))
    client.setQueryData(KEY, 'shown')
    open(client, { queryFn, staleTime: 0 })
    await settle()
    void client.refetchQueries({ queryKey: KEY })
    await settle()
    expect(answers).toHaveLength(2)
    answers[1]!('after the save')
    await settle()
    answers[0]!('before the save')
    await settle()
    expect(store.get('alice ["things"]')?.data).toBe('after the save')
  })

  it('tries again where one request was lost, and shows that answer', async () => {
    const { client, keep, kept } = setup()
    keep(KEY, 'old')
    const queryFn = vi.fn().mockRejectedValueOnce(noAnswer()).mockResolvedValue('new')
    const page = open(client, { queryFn })
    await settle()
    expect(page.result().data).toBe('new')
    expect(page.seen).not.toContain('old')
    expect(kept.shownFrom.value.size).toBe(0)
  })
})

describe('the server cannot be reached', () => {
  it('shows the kept copy at once, as old as it is', async () => {
    const { ask, client, goAway, keep, kept } = setup()
    keep(KEY, 'old')
    goAway()
    const page = open(client, { queryFn: ask })
    await settle()
    expect(page.result()).toMatchObject({
      data: 'old',
      dataUpdatedAt: NOW - HOUR,
      isStale: true,
      status: 'success',
    })
    expect(ask).toHaveBeenCalledOnce()
    expect([...kept.shownFrom.value]).toEqual([['["things"]', NOW - HOUR]])
  })

  it('asks nothing more of it once that is known', async () => {
    const { ask, client, goAway, keep, reachable } = setup()
    keep(KEY, 'old')
    goAway()
    reachable.value = false
    const page = open(client, { queryFn: ask, refetchInterval: 1_000 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(page.result().data).toBe('old')
    expect(page.seen.filter((shown) => shown === 'pending').length).toBeLessThanOrEqual(1)
    expect(ask).not.toHaveBeenCalled()
  })

  it('shows the error at once where nothing is kept, without more tries', async () => {
    const { ask, client, goAway, kept } = setup()
    goAway()
    const page = open(client, { queryFn: ask })
    await settle()
    expect(page.result().status).toBe('error')
    expect(ask).toHaveBeenCalledOnce()
    expect(kept.shownFrom.value.size).toBe(0)
  })

  it('leaves what a page already shows, marked with when it was given', async () => {
    const { ask, client, goAway, kept } = setup()
    const page = open(client, { queryFn: ask })
    await settle()
    goAway()
    await vi.advanceTimersByTimeAsync(HOUR)
    await client.refetchQueries({ queryKey: KEY })
    expect(page.result()).toMatchObject({ data: 'answer 1', dataUpdatedAt: NOW, status: 'success' })
    expect(kept.shownFrom.value.get('["things"]')).toBe(NOW)
  })

  it('serves fetchQuery too', async () => {
    const { ask, client, goAway, keep } = setup()
    keep(KEY, 'old')
    goAway()
    await expect(client.fetchQuery({ queryFn: ask, queryKey: KEY })).resolves.toBe('old')
    await expect(client.ensureQueryData({ queryFn: ask, queryKey: KEY })).resolves.toBe('old')
  })

  it('serves all pages of an infinite query together, and stays with them when more are asked for', async () => {
    const { goAway, kept, newClient, state } = setup()
    const queryFn = vi.fn(async ({ pageParam }: { pageParam: unknown }) => {
      if (state.away) throw noAnswer()
      return Number(pageParam) * 10
    })
    const list = (client: QueryClient) => {
      const observer = new InfiniteQueryObserver(client, {
        getNextPageParam: (_last, pages) => pages.length + 1,
        initialPageParam: 1,
        queryFn,
        queryKey: KEY,
      })
      stops.push(observer.subscribe(() => undefined))
      return observer
    }
    const first = list(newClient())
    await settle()
    await first.fetchNextPage()
    expect(first.getCurrentResult().data?.pages).toEqual([10, 20])

    goAway()
    const second = list(newClient())
    await settle()
    expect(second.getCurrentResult().data).toEqual({ pageParams: [1, 2], pages: [10, 20] })
    expect(kept.shownFrom.value.size).toBe(1)
    await second.fetchNextPage()
    expect(second.getCurrentResult()).toMatchObject({ data: { pages: [10, 20] }, status: 'success' })
  })

  it('leaves a copy alone that is not the account', async () => {
    const { ask, client, goAway, keep, state } = setup()
    keep(KEY, 'hers')
    state.user = 'bob'
    goAway()
    const page = open(client, { queryFn: ask })
    await settle()
    expect(page.result().status).toBe('error')
    expect(page.seen).not.toContain('hers')
  })

  it('does not even look for one while nobody is signed in', async () => {
    const { answers, ask, client, goAway, state } = setup()
    state.user = undefined
    const page = open(client, { queryFn: ask })
    await settle()
    expect(page.result().data).toBe('answer 1')
    goAway()
    void client.refetchQueries({ queryKey: KEY })
    await settle()
    expect(page.result().status).toBe('error')
    expect(answers.read).not.toHaveBeenCalled()
    expect(answers.write).not.toHaveBeenCalled()
  })

  it.each<[string, string | undefined]>([
    ['signs out', undefined],
    ['gives way to another', 'bob'],
  ])('shows nothing of an account that %s while its copy is read', async (_case, next) => {
    const { answers, ask, client, goAway, state } = setup()
    let give: (kept: KeptAnswer) => void = () => undefined
    answers.read.mockImplementation(() => new Promise((resolve) => (give = resolve)))
    goAway()
    const page = open(client, { queryFn: ask })
    await settle()
    expect(answers.read).toHaveBeenCalledOnce()
    state.user = next
    give({ data: 'hers', saved_at: NOW })
    await settle()
    expect(page.result().status).toBe('error')
    expect(page.seen).not.toContain('hers')
  })

  it('keeps nothing of an account that signs out while the server answers', async () => {
    const { answers, client, state } = setup()
    let answer: (data: string) => void = () => undefined
    open(client, { queryFn: () => new Promise<string>((resolve) => (answer = resolve)) })
    await settle()
    state.user = 'bob'
    answer('hers')
    await settle()
    expect(answers.write).not.toHaveBeenCalled()
  })

  it('gives the error when the database does not answer either', async () => {
    const { answers, ask, client, goAway } = setup()
    answers.read.mockImplementation(() => new Promise(() => undefined))
    goAway()
    const page = open(client, { queryFn: ask })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(page.result().status).toBe('error')
  })
})

describe('changes while the server cannot be reached', () => {
  const optimistic = async ({ ask, client, goAway }: Setup) => {
    const page = open(client, { queryFn: ask })
    await settle()
    await vi.advanceTimersByTimeAsync(HOUR)
    goAway()
    await client
      .getMutationCache()
      .build(client, {
        mutationFn: () => Promise.reject(noAnswer()),
        onMutate: () => void client.setQueryData(KEY, 'hoped for'),
        onSettled: () => client.invalidateQueries({ queryKey: KEY }),
      })
      .execute(undefined)
      .catch(() => undefined)
    await settle()
    return page
  }

  it('take back what a page hoped for when its save fails and it loads again', async () => {
    const page = await optimistic(setup())
    expect(page.result()).toMatchObject({ data: 'answer 1', status: 'success' })
    expect(page.seen).toContain('hoped for')
  })

  it('leave what an earlier save put there', async () => {
    const { ask, client, goAway } = setup()
    const page = open(client, { queryFn: ask })
    await settle()
    await vi.advanceTimersByTimeAsync(HOUR)
    client.setQueryData(KEY, 'saved')
    await vi.advanceTimersByTimeAsync(HOUR)
    goAway()
    await client.refetchQueries({ queryKey: KEY })
    expect(page.result()).toMatchObject({ data: 'saved', dataUpdatedAt: NOW + HOUR + 20 })
  })
})

describe('a change where nothing was loaded before', () => {
  it('is not taken for an answer', async () => {
    const { ask, client, goAway, kept } = setup()
    goAway()
    const page = open(client, { queryFn: ask })
    await settle()
    await client
      .getMutationCache()
      .build(client, {
        mutationFn: () => Promise.reject(noAnswer()),
        onMutate: () => void client.setQueryData(KEY, 'hoped for'),
        onSettled: () => client.invalidateQueries({ queryKey: KEY }),
      })
      .execute(undefined)
      .catch(() => undefined)
    await settle()
    expect(page.result().status).toBe('error')
    expect(kept.shownFrom.value.size).toBe(0)
  })
})

describe('the server is back', () => {
  it('loads what shows a kept copy or an error again, whatever its refetchOnReconnect', async () => {
    const { ask, back, client, goAway, keep, kept } = setup()
    keep(KEY, 'old')
    goAway()
    const options = { queryFn: ask, refetchOnReconnect: false, retry: false }
    const shown = open(client, options)
    const failed = open(client, { ...options, queryKey: ['other'] })
    await settle()
    expect(failed.result().status).toBe('error')
    back()
    await settle()
    expect([shown.result().data, failed.result().data].sort()).toEqual(['answer 1', 'answer 2'])
    expect(kept.shownFrom.value.size).toBe(0)
  })

  it('leaves the rest alone', async () => {
    const { ask, back, client, goAway } = setup()
    open(client, { queryFn: ask })
    await settle()
    goAway()
    back()
    await settle()
    expect(ask).toHaveBeenCalledOnce()
  })

  it('loads a page that has been left when it is opened again', async () => {
    const { ask, back, client, goAway, keep } = setup()
    keep(KEY, 'old', NOW)
    goAway()
    open(client, { queryFn: ask }).stop()
    await settle()
    back()
    await settle()
    expect(ask).toHaveBeenCalledOnce()
    const page = open(client, { queryFn: ask })
    await settle()
    expect(page.result().data).toBe('answer 1')
  })

  it('says when a query that had only a kept copy is answered, but not of one that was answered before', async () => {
    const { ask, back, client, goAway, keep, kept } = setup()
    const answered: unknown[] = []
    kept.onFirstAnswer((query, differs) => answered.push([query.queryKey[0], differs]))
    open(client, { queryFn: ask, queryKey: ['mine'] })
    await settle()
    keep(KEY, 'old')
    goAway()
    open(client, { queryFn: ask })
    void client.refetchQueries({ queryKey: ['mine'] })
    await settle()
    await client.refetchQueries({ queryKey: KEY })
    expect(kept.shownFrom.value.size).toBe(2)
    const onlyKept = () => client.getQueryCache().findAll({ predicate: kept.onlyKept })
    expect(onlyKept().map(({ queryKey }) => queryKey[0])).toEqual(['things'])
    expect(answered).toEqual([])
    back()
    await settle()
    expect(answered).toEqual([['things', true]])
    expect(onlyKept()).toEqual([])
  })

  it('says that nothing is new when the answer is what was kept', async () => {
    const { back, client, goAway, keep, kept, state } = setup()
    const differed: boolean[] = []
    kept.onFirstAnswer((_query, differs) => differed.push(differs))
    keep(KEY, { at: new Date(NOW), rows: [1] })
    goAway()
    open(client, {
      queryFn: async () => {
        if (state.away) throw noAnswer()
        return { at: new Date(NOW), rows: [1] }
      },
    })
    await settle()
    expect(kept.showsKept(KEY)).toBe(true)
    back()
    await settle()
    expect(differed).toEqual([false])
    expect(kept.showsKept(KEY)).toBe(false)
  })

  it('takes what a page starts with, as loaded at 0, for a kept copy', async () => {
    const { ask, client, goAway, kept } = setup()
    goAway()
    open(client, { initialData: 'cached', initialDataUpdatedAt: 0, queryFn: ask })
    await settle()
    expect(client.getQueryCache().findAll({ predicate: kept.onlyKept })).toHaveLength(1)
  })

  it('loads again what was given a kept copy just as it came back', async () => {
    const { answers, ask, back, client, goAway, reachable } = setup()
    let give: (kept: KeptAnswer) => void = () => undefined
    answers.read.mockImplementationOnce(() => new Promise((resolve) => (give = resolve)))
    goAway()
    reachable.value = false
    const page = open(client, { queryFn: ask })
    await settle()
    back()
    give({ data: 'old', saved_at: NOW - HOUR })
    await settle()
    expect(page.result().data).toBe('answer 1')
  })
})

describe('a server that is silent', () => {
  const silent = (answer: { give?: (data: string) => void } = {}) =>
    vi.fn(() => new Promise<string>((resolve) => (answer.give = resolve)))

  it('gives way to a kept copy after a while when it answers nothing else either', async () => {
    const { client, goAway, keep, kept } = setup()
    keep(KEY, 'old')
    goAway()
    const page = open(client, { queryFn: silent() })
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1)
    expect(page.result().status).toBe('pending')
    await vi.advanceTimersByTimeAsync(1)
    expect(page.result().data).toBe('old')
    expect(kept.shownFrom.value.size).toBe(1)
  })

  it('is waited for when it answers other requests', async () => {
    const answer: { give?: (data: string) => void } = {}
    const { check, client, keep } = setup()
    keep(KEY, 'old')
    const page = open(client, { queryFn: silent(answer) })
    await vi.advanceTimersByTimeAsync(3 * SILENCE_MS)
    expect(check).toHaveBeenCalledOnce()
    expect(page.result().status).toBe('pending')
    answer.give?.('new')
    await settle()
    expect(page.result().data).toBe('new')
  })

  it('is not stood in for once the account has changed', async () => {
    const { check, client, goAway, keep, reachable, state } = setup()
    keep(KEY, 'hers')
    goAway()
    check.mockImplementation(async () => {
      state.user = 'bob'
      reachable.value = false
      return false
    })
    const page = open(client, { queryFn: silent() })
    await vi.advanceTimersByTimeAsync(2 * SILENCE_MS)
    expect(check).toHaveBeenCalledOnce()
    expect(page.result().data).toBeUndefined()
  })

  it('is waited for where nothing is kept', async () => {
    const { check, client, goAway } = setup()
    goAway()
    const page = open(client, { queryFn: silent() })
    await vi.advanceTimersByTimeAsync(3 * SILENCE_MS)
    expect(page.result().status).toBe('pending')
    expect(check).not.toHaveBeenCalled()
  })
})

describe('what is kept under which key', () => {
  it('lets the last rolling window stand in for the one of today', async () => {
    const { ask, client, goAway } = setup()
    const window = (start: string, days: number) => ({
      meta: { kept_as: ['sleep', days] },
      queryFn: ask,
      queryKey: ['sleep', start, days],
    })
    open(client, window('2026-12-01', 30))
    await settle()
    goAway()
    const today = open(client, window('2026-12-02', 30))
    const other = open(client, window('2026-12-02', 90))
    await settle()
    expect(today.result().data).toBe('answer 1')
    expect(other.result().status).toBe('error')
  })

  it('does not mix such a key up with the same key of another query', () => {
    expect(keptKey({ meta: { kept_as: ['a'] }, queryKey: ['a', '2026-12-01'] })).not.toBe(
      keptKey({ meta: undefined, queryKey: ['a'] }),
    )
  })

  it('keeps nothing of a query that says so', async () => {
    const { answers, ask, client, goAway } = setup()
    const page = open(client, { meta: { keep: false }, queryFn: ask })
    await settle()
    expect(page.result().data).toBe('answer 1')
    goAway()
    void client.refetchQueries({ queryKey: KEY })
    await settle()
    expect(page.result().status).toBe('error')
    expect(answers.write).not.toHaveBeenCalled()
    expect(answers.read).not.toHaveBeenCalled()
  })

  it('never keeps the listed ones', () => {
    for (const name of NOT_KEPT) expect(keptKey({ meta: undefined, queryKey: [name, 1] })).toBeUndefined()
    expect([...NOT_KEPT].sort()).toMatchInlineSnapshot(`
      [
        "adminFederationDeliveryFailures",
        "adminOidcProviders",
        "adminPublicTagBlocks",
        "adminPublicTagHidden",
        "adminRelays",
        "adminSettings",
        "adminSignInSettings",
        "adminUserUsage",
        "adminUsers",
        "apiTokens",
        "archiveImportItems",
        "archiveImports",
        "article-export",
        "article-preview",
        "auditLog",
        "challengePreview",
        "connectedApps",
        "dashboard-share-preview",
        "exercise-share-preview",
        "exploreCorrelation",
        "goalPreview",
        "healthBridgeDevices",
        "importJobs",
        "mergeFoodItemPreview",
        "myEmail",
        "nextcloudLoginPoll",
        "oidcLinks",
        "oidcProviders",
        "passkeys",
        "push",
        "recipeIngredients",
        "recipePreview",
        "recipeSearch",
        "screentime-recategorization",
        "session",
        "share-preview",
      ]
    `)
  })
})

describe('withKept', () => {
  it('asks the server first, and falls back to what it gave before', async () => {
    const { ask, goAway, kept } = setup()
    await expect(kept.withKept(KEY, ask)).resolves.toBe('answer 1')
    await expect(kept.withKept(KEY, ask)).resolves.toBe('answer 2')
    goAway()
    await expect(kept.withKept(KEY, ask)).resolves.toBe('answer 2')
    await expect(kept.withKept(['other'], ask)).rejects.toThrow('Network Error')
  })

  it('gives what a save put there since', async () => {
    const { ask, goAway, kept, state } = setup()
    await kept.withKept(KEY, ask)
    kept.keep(KEY, 'saved')
    goAway()
    await expect(kept.withKept(KEY, ask)).resolves.toBe('saved')
    state.user = undefined
    kept.keep(KEY, 'nobody’s')
    state.user = 'alice'
    await expect(kept.withKept(KEY, ask)).resolves.toBe('saved')
  })

  it('passes everything through while nobody is signed in', async () => {
    const { answers, ask, goAway, keep, kept, state } = setup()
    keep(KEY, 'old')
    state.user = undefined
    await expect(kept.withKept(KEY, ask)).resolves.toBe('answer 1')
    goAway()
    await expect(kept.withKept(KEY, ask)).rejects.toThrow('Network Error')
    expect(answers.write).not.toHaveBeenCalled()
  })
})

describe('drop', () => {
  it('forgets what was shown from a kept copy, and does not take it up again for a query that is gone', async () => {
    const { answers, ask, client, goAway, keep, kept } = setup()
    keep(KEY, 'old')
    goAway()
    open(client, { queryFn: ask })
    await settle()
    let give: (kept: KeptAnswer) => void = () => undefined
    answers.read.mockImplementationOnce(() => new Promise((resolve) => (give = resolve)))
    open(client, { queryFn: ask, queryKey: ['other'] })
    await settle()
    client.clear()
    kept.drop()
    expect(kept.shownFrom.value.size).toBe(0)
    give({ data: 'old', saved_at: NOW })
    await settle()
    expect(kept.shownFrom.value.size).toBe(0)
  })
})

describe('forgetShown', () => {
  it('deletes the copies that are shown, and only those, and loads them again', async () => {
    const { ask, back, client, goAway, keep, kept, store } = setup()
    keep(KEY, 'old')
    keep(['left'], 'old')
    keep(['status'], 'old')
    goAway()
    await kept.withKept(['status'], ask)
    const left = open(client, { queryFn: ask, queryKey: ['left'] })
    const page = open(client, { queryFn: ask })
    await settle()
    left.stop()
    expect(page.result().data).toBe('old')

    expect(kept.forgetShown()).toBe(true)
    await settle()
    expect([...store.keys()]).toEqual(['alice ["left"]'])
    expect(page.result()).toMatchObject({ data: undefined, status: 'error' })
    expect(kept.forgetShown()).toBe(false)
    back()
    await settle()
    expect(page.result().data).toBe('answer 1')
  })

  it('leaves what `withKept` gave to something that is gone', async () => {
    const { ask, goAway, keep, kept, store } = setup()
    keep(KEY, 'old')
    keep(['other'], 'old')
    goAway()
    const [left, leftEarly] = [new AbortController(), new AbortController()]
    await kept.withKept(KEY, ask, left.signal)
    left.abort()
    const late = kept.withKept(['other'], ask, leftEarly.signal)
    leftEarly.abort()
    await late
    expect(kept.forgetShown()).toBe(false)
    expect(store.size).toBe(2)
  })

  it('has nothing to delete where the server answered', async () => {
    const { answers, ask, client, kept, store } = setup()
    open(client, { queryFn: ask })
    await kept.withKept(['status'], ask)
    await settle()
    expect(kept.forgetShown()).toBe(false)
    expect(answers.remove).not.toHaveBeenCalled()
    expect(store.size).toBe(2)
  })
})
