import axios, { type InternalAxiosRequestConfig } from 'axios'
import { expect, it, vi } from 'vitest'

import { fetchConfirmation, startConfirmationWait } from './confirmation'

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

it('starts the wait of the session it is given', async () => {
  const data = { confirmed_until: null, success: true, wait_until: '2027-01-01T10:53:20.000Z' }
  const sent: InternalAxiosRequestConfig[] = []
  axios.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    sent.push(config)
    return { config, data, headers: {}, status: 200, statusText: '' }
  }
  expect(await startConfirmationWait('stored')).toEqual(data)
  expect(sent.map(({ headers, method, url }) => [method, url, headers.get('Authorization')])).toEqual([
    ['post', 'http://api.test/auth/confirmation/wait', 'Bearer stored'],
  ])
})
