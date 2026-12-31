// @vitest-environment jsdom
import { type ComponentType, type FunctionComponent, h, render } from 'preact'
import { LocationProvider, Route, Router, useLocation } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./config', () => ({ API_URL: 'http://api.test' }))

import { CHUNK_RELOAD_FLAG, lazyPage, loadWithReloadOnce } from './lazyPage'
import { isPageMissing } from './state/missing-page'
import { serverReach } from './state/server-reach'

const memoryStorage = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    removeItem: (key: string) => void data.delete(key),
    setItem: (key: string, value: string) => void data.set(key, value),
  }
}

const throwingStorage = () => {
  throw new Error('SecurityError')
}

const reachable = async () => true

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('loadWithReloadOnce', () => {
  it('returns the module and clears the flag on success', async () => {
    const storage = memoryStorage({ [CHUNK_RELOAD_FLAG]: '1' })
    const reload = vi.fn()
    const module = { Page: () => null }
    await expect(
      loadWithReloadOnce(() => Promise.resolve(module), { reachable, reload, storage: () => storage }),
    ).resolves.toBe(module)
    expect(storage.data.has(CHUNK_RELOAD_FLAG)).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  it('reloads and sets the flag on the first failure', async () => {
    const storage = memoryStorage()
    const reload = vi.fn()
    let settled = false
    void loadWithReloadOnce(() => Promise.reject(new Error('404')), {
      reachable,
      reload,
      storage: () => storage,
    }).finally(() => (settled = true))
    await flush()
    expect(reload).toHaveBeenCalledOnce()
    expect(storage.data.get(CHUNK_RELOAD_FLAG)).toBe('1')
    expect(settled).toBe(false)
  })

  it('rethrows on a second consecutive failure', async () => {
    const storage = memoryStorage({ [CHUNK_RELOAD_FLAG]: '1' })
    const reload = vi.fn()
    await expect(
      loadWithReloadOnce(() => Promise.reject(new Error('404')), {
        reachable,
        reload,
        storage: () => storage,
      }),
    ).rejects.toThrow('404')
    expect(reload).not.toHaveBeenCalled()
  })

  it('rethrows without reloading when storage throws', async () => {
    const reload = vi.fn()
    await expect(
      loadWithReloadOnce(() => Promise.reject(new Error('404')), {
        reachable,
        reload,
        storage: throwingStorage,
      }),
    ).rejects.toThrow('404')
    expect(reload).not.toHaveBeenCalled()
  })

  it('still returns the module when storage throws on success', async () => {
    const module = { Page: () => null }
    await expect(
      loadWithReloadOnce(() => Promise.resolve(module), {
        reachable,
        reload: vi.fn(),
        storage: throwingStorage,
      }),
    ).resolves.toBe(module)
  })

  it('neither reloads nor sets the flag while the server cannot be reached', async () => {
    const storage = memoryStorage()
    const reload = vi.fn()
    await expect(
      loadWithReloadOnce(() => Promise.reject(new Error('Failed to fetch')), {
        reachable: async () => false,
        reload,
        storage: () => storage,
      }),
    ).resolves.toBe('away')
    expect(reload).not.toHaveBeenCalled()
    expect(storage.data.size).toBe(0)
  })
})

describe('lazyPage', () => {
  const Page = ({ id }: { id?: string }) => h('h1', {}, `Page ${id}`)
  const load = vi.fn<() => Promise<{ Page: typeof Page }>>()
  const reload = vi.fn()
  let storage = memoryStorage()
  let root: HTMLElement
  let goTo: (path: string) => void
  const Home = () => h('h1', {}, 'Home')
  const Shell = ({ page }: { page: ComponentType<{ id?: string }> }) => {
    goTo = useLocation().route
    return h(Router, null, [
      h(Route, { component: Home, path: '/' }),
      h(Route, { component: page as FunctionComponent, path: '/page/:id' }),
    ])
  }
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))
  const start = async () => {
    const page = lazyPage(load, 'Page', { reachable: serverReach.check, reload, storage: () => storage })
    await act(() => render(h(LocationProvider, {}, h(Shell, { page })), root))
  }
  const go = async (path: string) => {
    await act(() => goTo(path))
    await settle()
  }
  const server = (there: boolean) =>
    vi.stubGlobal('fetch', async () => {
      if (!there) throw new TypeError('Failed to fetch')
      return new Response('{}')
    })

  beforeEach(() => {
    storage = memoryStorage()
    history.replaceState(null, '', '/')
    vi.stubGlobal('scrollTo', () => undefined)
    load.mockRejectedValue(new TypeError('Failed to fetch'))
    root = document.createElement('div')
    document.body.append(root)
  })
  afterEach(async () => {
    await act(() => render(null, root))
    root.remove()
    serverReach.answered()
    vi.unstubAllGlobals()
    vi.resetAllMocks()
  })

  it('says that the page needs a connection, and opens it by itself once there is one', async () => {
    server(false)
    await start()
    await go('/page/7')
    expect(root.textContent).toContain('needs a connection')
    expect(isPageMissing()).toBe(true)
    load.mockResolvedValue({ Page })
    await act(() => serverReach.answered())
    await settle()
    expect(root.textContent).toBe('Page 7')
    expect(isPageMissing()).toBe(false)
    await go('/')
    await go('/page/8')
    expect(root.textContent).toBe('Page 8')
    expect(load).toHaveBeenCalledTimes(2)
    expect(reload).not.toHaveBeenCalled()
  })

  it('opens it when the server came back while another page was open', async () => {
    server(false)
    await start()
    await go('/page/7')
    await go('/')
    await act(() => serverReach.answered())
    load.mockResolvedValue({ Page })
    await go('/page/7')
    expect(root.textContent).toBe('Page 7')
  })

  it('reloads once the server is back when the page still cannot be loaded', async () => {
    server(false)
    await start()
    await go('/page/7')
    server(true)
    await act(() => void serverReach.check())
    await settle()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('says that a page is broken when a reload did not help', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    storage = memoryStorage({ [CHUNK_RELOAD_FLAG]: '1' })
    server(true)
    await start()
    await go('/page/7')
    expect(root.textContent).toContain('could not be loaded')
    expect(reload).not.toHaveBeenCalled()
  })
})
