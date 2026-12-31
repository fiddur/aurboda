import { signal } from '@preact/signals'
import { type Query, QueryClient, QueryObserver } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createPageRenewal } from './page-renewal'

const setup = () => {
  const onlyKept = new Set<Query>()
  const answered = new Set<(query: Query) => void>()
  const back = new Set<() => void>()
  const looks: (() => void)[] = []
  const reachable = signal(true)
  const busy = vi.fn(() => false)
  const client = new QueryClient({ defaultOptions: { queries: { networkMode: 'always', retry: false } } })
  const renewal = createPageRenewal({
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
      onBack: (listener) => {
        back.add(listener)
        return () => void back.delete(listener)
      },
      reachable,
    },
  })
  renewal.follow(client)

  /** A query that a page shows a kept copy of, and is asking the server for again. */
  const shows = (...queryKey: string[]) => {
    let settle: { resolve: (data: string) => void; reject: (error: Error) => void } | undefined
    const observer = new QueryObserver(client, {
      initialData: 'kept',
      queryFn: () => new Promise<string>((resolve, reject) => (settle = { reject, resolve })),
      queryKey,
      staleTime: Infinity,
    })
    const leave = observer.subscribe(() => undefined)
    const query = client.getQueryCache().find({ queryKey })!
    onlyKept.add(query)
    void observer.refetch()
    return {
      answer: async () => {
        onlyKept.delete(query)
        settle?.resolve('new')
        await flush()
        answered.forEach((listener) => listener(query))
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
  return { busy, comeBack, reachable, renewal, shows }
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
})
