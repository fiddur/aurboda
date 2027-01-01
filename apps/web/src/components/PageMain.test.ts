// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import { type FunctionComponent, h, render } from 'preact'
import { LocationProvider, Route, Router, useLocation } from 'preact-iso'
import { useState } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ kept: new Map<string, { data: unknown; saved_at: number }>() }))
vi.mock('../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../state/auth', () => {
  const auth = { value: { token: 't', user: 'alice' } }
  return { auth, storedAuth: () => auth.value }
})
vi.mock('../state/kept-answers', () => ({
  createKeptAnswers: () => ({
    drop: () => undefined,
    read: async (_user: string, key: string) => mocks.kept.get(key),
    write: () => undefined,
  }),
}))

import { setLeaveGuard } from '../leaveGuard'
import { keptQueries, pageRenewal } from '../state/kept'
import { useHeldPage } from '../state/page-hold'
import { serverReach } from '../state/server-reach'
import { PageMain } from './PageMain'

let away = false
let name = ''
const load = async (value: () => unknown) => {
  if (away) throw new AxiosError('Network Error', 'ERR_NETWORK')
  return value()
}

const saves = vi.fn()
const Form = ({ initial }: { initial: string }) => {
  const [value, setValue] = useState(initial)
  const [open, setOpen] = useState(false)
  return h('div', {}, [
    h('input', {
      onBlur: () => saves(value),
      onInput: (event: InputEvent) => setValue((event.target as HTMLInputElement).value),
      value,
    }),
    h('button', { class: 'open', onClick: () => setOpen(true), type: 'button' }),
    h('form', {}, h('button', { class: 'choice', type: 'button' })),
    open && h('dialog', {}),
  ])
}
const Profile = () => {
  const { data } = useQuery({ queryFn: () => load(() => name), queryKey: ['profile'] })
  return data === undefined ? h('p', {}, 'Loading') : h(Form, { initial: data as string })
}
const Held = () => {
  useHeldPage()
  return h(Profile, {})
}
const Other = () => h('p', {}, 'Other')

let goTo: (path: string) => void = () => undefined
const Shell = () => {
  const { path, route } = useLocation()
  goTo = route
  return h(
    PageMain,
    { path } as never,
    h(Router as FunctionComponent, {}, [
      h(Route, { component: Profile, path: '/' }),
      h(Route, { component: Held, path: '/held' }),
      h(Route, { component: Other, path: '/other' }),
    ]),
  )
}

let root: HTMLElement
let client: QueryClient
let stops: (() => void)[]
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))
const open = async (path = '/') => {
  window.history.replaceState(null, '', path)
  await act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, {}, h(Shell, {}))), root))
  await settle()
}
const go = async (path: string) => {
  await act(() => goTo(path))
  await settle()
}
const goAway = async () => {
  away = true
  await serverReach.check()
}
const comeBack = async () => {
  away = false
  await act(() => serverReach.answered())
  await settle()
}
const main = () => root.querySelector('main')!
const field = () => root.querySelector('input')
const type = (text: string) =>
  act(() => {
    field()!.value = text
    field()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
const click = (selector: string) => act(() => root.querySelector<HTMLElement>(selector)!.click())

beforeEach(() => {
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
  vi.stubGlobal('scrollTo', () => undefined)
  mocks.kept.clear()
  mocks.kept.set('["profile"]', { data: 'Old', saved_at: 1_000 })
  away = false
  name = 'New'
  client = new QueryClient({
    defaultOptions: {
      queries: { networkMode: 'always', persister: keptQueries.persister, retry: false, staleTime: 60_000 },
    },
  })
  stops = [keptQueries.follow(client), pageRenewal.follow(client)]
  root = document.createElement('div')
  document.body.append(root)
})
afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  stops.forEach((stop) => stop())
  client.clear()
  setLeaveGuard(undefined)
  serverReach.answered()
  vi.unstubAllGlobals()
  saves.mockClear()
})

describe('a form filled from a kept copy', () => {
  it('has the fresh value once the server is back, where the page stood', async () => {
    await goAway()
    await open()
    expect(field()?.value).toBe('Old')
    const before = main()
    before.scrollTop = 120
    await comeBack()
    expect(field()?.value).toBe('New')
    expect(main()).not.toBe(before)
    expect(main().scrollTop).toBe(120)
  })

  it('is not saved by the field that loses the focus as the page goes', async () => {
    await goAway()
    await open()
    const old = field()!
    old.dispatchEvent(new FocusEvent('focusout'))
    expect(saves).toHaveBeenCalledExactlyOnceWith('Old')
    await comeBack()
    old.dispatchEvent(new FocusEvent('focusout'))
    expect(saves).toHaveBeenCalledOnce()
    field()!.dispatchEvent(new FocusEvent('focusout'))
    expect(saves).toHaveBeenLastCalledWith('New')
  })

  it('stays as it is once the person has typed', async () => {
    await goAway()
    await open()
    await type('Mine')
    const before = main()
    await comeBack()
    expect(client.getQueryData(['profile'])).toBe('New')
    expect(field()?.value).toBe('Mine')
    expect(main()).toBe(before)
  })

  it.each<[string, () => unknown]>([
    ['a choice in the form is clicked', () => click('.choice')],
    [
      'a leave guard has something unsaved',
      () => setLeaveGuard({ allow: () => false, message: '', unsaved: () => true }),
    ],
  ])('stays as it is when %s', async (_case, change) => {
    await goAway()
    await open()
    await change()
    await comeBack()
    expect(field()?.value).toBe('Old')
  })

  it('stays as it is in a page that holds itself', async () => {
    await goAway()
    await open('/held')
    await comeBack()
    expect(field()?.value).toBe('Old')
  })

  it('waits for the next time when the server is gone again before it answered', async () => {
    await goAway()
    await open()
    await act(async () => {
      serverReach.answered()
      await serverReach.check()
    })
    await settle()
    expect(field()?.value).toBe('Old')
    await comeBack()
    expect(field()?.value).toBe('New')
  })

  it('counts what was typed only for the page it was typed in', async () => {
    await goAway()
    await open()
    await type('Mine')
    await go('/other')
    await go('/')
    expect(field()?.value).toBe('Old')
    await comeBack()
    expect(field()?.value).toBe('New')
  })

  it('is not filled from it when the page is opened after the server is back', async () => {
    await goAway()
    await open()
    await go('/other')
    await comeBack()
    const before = main()
    await go('/')
    expect(field()?.value).toBe('New')
    expect(main()).toBe(before)
  })
})

describe('a page loaded from the server that lost it later', () => {
  it('keeps its dialogs, its form and its place', async () => {
    await open()
    expect(field()?.value).toBe('New')
    await click('.open')
    const before = main()
    await goAway()
    await act(() => client.refetchQueries({ queryKey: ['profile'] }))
    expect(keptQueries.shownFrom.value.size).toBe(1)
    name = 'Newer'
    await comeBack()
    expect(client.getQueryData(['profile'])).toBe('Newer')
    expect(main()).toBe(before)
    expect(root.querySelector('dialog')).not.toBeNull()
    expect(field()?.value).toBe('New')
  })
})
