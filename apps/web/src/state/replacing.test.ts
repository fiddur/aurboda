import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { PageVisit } from './page-renewal'

import { guardReplacing } from './replacing'

const visit = (row: Partial<PageVisit> = {}): PageVisit => ({
  changed: false,
  due: false,
  kept: new Set(),
  outdated: false,
  refused: false,
  ...row,
})
const old = visit({ outdated: true })

const send = vi.fn(async (config: InternalAxiosRequestConfig) => ({
  config,
  data: {},
  headers: {},
  status: 200,
  statusText: '',
}))
let page: PageVisit
const mayReplace = vi.fn(async (_from: PageVisit) => undefined)
const setup = () => {
  const client = axios.create({ adapter: send })
  guardReplacing(client, { mayReplace, visit: () => page })
  return client
}
beforeEach(() => {
  vi.clearAllMocks()
  page = old
})

describe('guardReplacing', () => {
  it.each(['put', 'patch'] as const)('asks before a %s, for the page it started from', async (method) => {
    const sent = setup()[method]('/list', { rows: [] })
    page = visit()
    await sent
    expect(mayReplace).toHaveBeenCalledExactlyOnceWith(old)
    expect(send).toHaveBeenCalledOnce()
  })

  it('does not send what may not be replaced', async () => {
    mayReplace.mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'))
    await expect(setup().put('/list')).rejects.toThrow('Network Error')
    expect(send).not.toHaveBeenCalled()
  })

  it('goes by the page the change was made in when that is given, and changes that one', async () => {
    page = visit()
    await setup().patch('/list', {}, { from_page: () => old })
    expect(mayReplace).toHaveBeenCalledOnce()
    expect(mayReplace.mock.lastCall?.[0]).toBe(old)
    page = old
    await setup().patch('/list', {}, { from_page: () => visit() })
    expect(mayReplace).toHaveBeenCalledOnce()
  })

  it('leaves other requests, and pages without a kept copy, alone', async () => {
    const client = setup()
    await client.get('/list')
    await client.post('/list')
    await client.delete('/list')
    await client.patch('/list', {}, { replaces_knowingly: true })
    page = visit()
    await client.patch('/list')
    expect(mayReplace).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledTimes(5)
  })
})
