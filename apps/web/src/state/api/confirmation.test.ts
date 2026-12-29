import axios, { type InternalAxiosRequestConfig } from 'axios'
import { expect, it, vi } from 'vitest'

import { fetchConfirmation } from './confirmation'

vi.mock('../../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../auth', () => ({ auth: { value: { token: 'session' } } }))

it('asks with the session of the tab, and waits five seconds at most', async () => {
  const data = { confirmed_until: null, passkey: true, password: true, providers: [], success: true }
  const sent: InternalAxiosRequestConfig[] = []
  axios.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    sent.push(config)
    return { config, data, headers: {}, status: 200, statusText: '' }
  }
  expect(await fetchConfirmation()).toEqual(data)
  expect(sent.map(({ headers, timeout, url }) => [url, headers.get('Authorization'), timeout])).toEqual([
    ['http://api.test/auth/confirmation', 'Bearer session', 5000],
  ])
})
