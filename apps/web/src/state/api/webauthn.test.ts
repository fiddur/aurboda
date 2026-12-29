import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { expect, it, vi } from 'vitest'

import { registerPasskey } from './webauthn'

vi.mock('../../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../auth', () => ({ auth: { value: { token: 'session' } } }))

it('a passkey the server refuses to add shows the server’s text, or the error’s own without one', async () => {
  let data: unknown = { error: 'Log in again first.' }
  axios.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    const response = { config, data, headers: {}, status: 403, statusText: '' }
    throw new AxiosError('Request failed with status code 403', 'ERR_BAD_REQUEST', config, null, response)
  }
  expect(await registerPasskey()).toEqual({ error: 'Log in again first.', verified: false })
  data = undefined
  expect((await registerPasskey()).error).toBe('Request failed with status code 403')
})
