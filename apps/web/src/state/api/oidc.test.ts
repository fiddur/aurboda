import axios, { type InternalAxiosRequestConfig } from 'axios'
import { expect, it, vi } from 'vitest'

import { startOidcConfirm } from './oidc'

vi.mock('../../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../auth', () => ({ auth: { value: { token: 'session' } } }))
vi.mock('../../utils/oidc', async (original) => ({
  ...(await original<object>()),
  rememberOidcVerifier: vi.fn(),
}))

const URL_THERE = 'https://provider.example/authorize?max_age=60'

it.each([
  ['with the address the provider knows', 'alice@example.org', { login_hint: 'alice@example.org' }],
  ['without one that is not known', null, {}],
])('starts a sign-in that only confirms, %s', async (_label, login_hint, hint) => {
  const sent: InternalAxiosRequestConfig[] = []
  axios.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    sent.push(config)
    const data = { authorization_url: URL_THERE, success: true, verifier: 'v' }
    return { config, data, headers: {}, status: 200, statusText: '' }
  }
  expect(await startOidcConfirm({ id: 'my provider', login_hint })).toBe(URL_THERE)
  expect(sent.map(({ url }) => url)).toEqual(['http://api.test/auth/oidc/my%20provider/start'])
  expect(JSON.parse(sent[0]?.data)).toEqual({ confirm: true, ...hint })
})
