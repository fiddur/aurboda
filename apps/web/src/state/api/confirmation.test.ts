import axios, { type InternalAxiosRequestConfig } from 'axios'
import { expect, it, vi } from 'vitest'

import { fetchConfirmation } from './confirmation'

vi.mock('../../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../auth', () => ({ auth: { value: { token: 'session' } } }))

it.each([
  ['the session of the tab', undefined, 'Bearer session'],
  ['the session it is given', 'stored', 'Bearer stored'],
])('asks with %s, and waits five seconds at most', async (_label, token, authorization) => {
  const data = { confirmed_until: null, passkey: true, password: true, providers: [], success: true }
  const sent: InternalAxiosRequestConfig[] = []
  axios.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    sent.push(config)
    return { config, data, headers: {}, status: 200, statusText: '' }
  }
  expect(await fetchConfirmation(token)).toEqual(data)
  expect(sent.map(({ headers, timeout, url }) => [url, headers.get('Authorization'), timeout])).toEqual([
    ['http://api.test/auth/confirmation', authorization, 5000],
  ])
})
