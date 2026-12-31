import { signal } from '@preact/signals'
import { type Query, QueryClient, QueryObserver } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createPageRenewal, NOT_SAVED } from './page-renewal'
import { isUnreachable } from './server-reach'

vi.mock('../config', () => ({ API_URL: 'http://api.test' }))

const setup = () => {
  const onlyKept = new Set<Query>()
  const answered = new Set<(query: Query, differs: boolean) => void>()
  const back = new Set<() => void>()
  const looks: (() => void)[] = []
  const reachable = signal(true)
  const busy = vi.fn(() => false)
  const ask = vi.fn(() => true)
  const check = vi.fn(async () => reachable.value)
  const client = new QueryClient({ defaultOptions: { queries: { networkMode: 'always', retry: false } } })
  const renewal = createPageRenewal({
    askToReplace: ask,
    busy,
    kept: {
      onFirstAnswer: (listener) => {
        answered.add(listener)
        return () => void answered.delete(listener)
      },
      onlyKept: (query) => onlyKept.has(query),
    },
    later: (look) => void looks.push(look),
    reach: {
      check,
      onBack: (listener) => {
        back.add(listener)
        return () => void back.delete(listener)
      },
      reachable,
    },
  })
  const answering = new Map<Query, boolean>()
  client.getQueryCache().subscribe((event) => {
    const differs = answering.get(event.query)
    if (event.type !== 'updated' || event.action.type !== 'success' || differs === undefined) return
    answering.delete(event.query)
    onlyKept.delete(event.query)
    answered.forEach((listener) => listener(event.query, differs))
  })
  renewal.follow(client)

  /** A query that a page shows a kept copy of, and is asking the server for again. */
  const shows = (...queryKey: string[]) => {
    let settle: { resolve: (data: string) => void; reject: (error: Error) => void } | undefined
    client.setQueryData(queryKey, 'kept')
    onlyKept.add(client.getQueryCache().find({ queryKey })!)
    const observer = new QueryObserver(client, {
      queryFn: () => new Promise<string>((resolve, reject) => (settle = { reject, resolve })),
      queryKey,
      staleTime: Infinity,
    })
    const leave = observer.subscribe(() => undefined)
    const query = client.getQueryCache().find({ queryKey })!
    void observer.refetch()
    return {
      /** With what the page holds already, unless `differs`. */
      answer: async (differs = true) => {
        answering.set(query, differs)
        settle?.resolve('new')
        await flush()
        look()
      },
      fail: async () => {
        settle?.reject(new Error('500'))
        await flush()
        look()
      },
      leave: () => {
        leave()
        look()
      },
    }
  }
  const look = () => looks.splice(0).forEach((run) => run())
  const comeBack = () => back.forEach((listener) => listener())
  return { ask, busy, client, comeBack, reachable, renewal, shows }
}
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 1))

let page: ReturnType<typeof setup>
beforeEach(() => {
  page = setup()
})
const rounds = () => page.renewal.round.value

describe('the page is mounted anew', () => {
  it('once, when all of its queries that had only a kept copy have their answers', async () => {
    const [a, b] = [page.shows('a'), page.shows('b')]
    await a.answer()
    expect(rounds()).toBe(0)
    await b.answer()
    expect(rounds()).toBe(1)
  })

  it('when the one still waited for fails, or is left', async () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((name) => page.shows(name))
    await a!.answer()
    await b!.fail()
    c!.leave()
    expect(rounds()).toBe(0)
    d!.leave()
    expect(rounds()).toBe(1)
  })

  it('for the settings alone, but not for what never fills a form, which is not waited for either', async () => {
    const [settings, plan, bell] = [
      page.shows('userSettings'),
      page.shows('myPlan'),
      page.shows('notifications', 'latest'),
    ]
    await plan.answer()
    expect(rounds()).toBe(0)
    await settings.answer()
    expect(rounds()).toBe(1)
    await bell.answer()
    expect(rounds()).toBe(1)
  })

  it('only after the next time the server is back when it went away again in between', async () => {
    const [a, b] = [page.shows('a'), page.shows('b')]
    page.reachable.value = false
    await a.answer()
    await b.fail()
    expect(rounds()).toBe(0)
    page.reachable.value = true
    await page.shows('b').answer()
    expect(rounds()).toBe(1)
  })
})

describe('the page stays', () => {
  it('when nothing was answered', async () => {
    await page.shows('a').fail()
    expect(rounds()).toBe(0)
  })

  it('when the person changed something in it, until another page is opened', async () => {
    page.renewal.changed()
    await page.shows('a').answer()
    expect(rounds()).toBe(0)
    page.renewal.opened()
    await page.shows('b').answer()
    expect(rounds()).toBe(1)
  })

  it('when something in it is unsaved or runs, also when that was saved since the server is back', async () => {
    page.busy.mockReturnValue(true)
    await page.shows('a').answer()
    expect(rounds()).toBe(0)
    page.comeBack()
    page.busy.mockReturnValue(false)
    await page.shows('b').answer()
    expect(rounds()).toBe(0)
  })

  it('when the answer was for a page that has been left', async () => {
    const [a, b] = [page.shows('a'), page.shows('b')]
    await a.answer()
    page.renewal.opened()
    await b.fail()
    expect(rounds()).toBe(0)
  })

  it('when the server has nothing else', async () => {
    await page.shows('a').answer(false)
    expect(rounds()).toBe(0)
  })
})

describe('a save that replaces what the server has', () => {
  const save = (from = page.renewal.visit()) => page.renewal.mayReplace(from)

  it('just goes on from a page that shows no kept copy', async () => {
    await save()
    expect(page.ask).not.toHaveBeenCalled()
  })

  it('waits for the answer, and goes on when that is what the page holds', async () => {
    const a = page.shows('a')
    let done = false
    const saved = save().then(() => (done = true))
    await flush()
    expect(done).toBe(false)
    await a.answer(false)
    await saved
    expect(page.ask).not.toHaveBeenCalled()
  })

  it('asks once when the server has something else, and goes on if the person says so', async () => {
    const a = page.shows('a')
    page.renewal.changed()
    await a.answer()
    await save()
    await save()
    expect(page.ask).toHaveBeenCalledOnce()
  })

  it('is refused if the person says no, without asking again until they do something', async () => {
    page.ask.mockReturnValue(false)
    page.renewal.changed()
    await page.shows('a').answer()
    await expect(save()).rejects.toThrow(NOT_SAVED)
    await expect(save()).rejects.toThrow(NOT_SAVED)
    expect(page.ask).toHaveBeenCalledOnce()
    page.renewal.acted()
    page.ask.mockReturnValue(true)
    await save()
    expect(page.ask).toHaveBeenCalledTimes(2)
  })

  it('does not wait or ask for data that the page went on from', async () => {
    const day = page.shows('meals', 'yesterday')
    day.leave()
    page.client.removeQueries({ queryKey: ['meals', 'yesterday'] })
    await save()
    expect(page.ask).not.toHaveBeenCalled()
  })

  it('fails as any other without a connection', async () => {
    page.shows('a')
    page.reachable.value = false
    const error: unknown = await save().catch((reason: unknown) => reason)
    expect(isUnreachable(error)).toBe(true)
    expect(page.ask).not.toHaveBeenCalled()
  })

  it('asks when the query gets no answer that tells', async () => {
    const a = page.shows('a')
    const saved = save()
    await a.fail()
    await saved
    expect(page.ask).toHaveBeenCalledOnce()
  })

  it('goes by the page it started from, also when that has been left', async () => {
    const a = page.shows('a')
    const saved = save()
    page.renewal.opened()
    await a.answer()
    await saved
    expect(page.ask).toHaveBeenCalledOnce()
    page.ask.mockClear()
    await save()
    expect(page.ask).not.toHaveBeenCalled()
  })

  it('does not ask after the page was mounted anew', async () => {
    const before = page.renewal.visit()
    await page.shows('a').answer()
    expect(rounds()).toBe(1)
    await save()
    expect(page.ask).not.toHaveBeenCalled()
    await save(before)
    expect(page.ask).toHaveBeenCalledOnce()
  })
})
