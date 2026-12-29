// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.hoisted(() => vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} }))

import { auth } from '../../state/auth'
import { AdminSettings } from './index'

const REFUSAL = 'Log in again first.'
const root = document.createElement('div')

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))
const errors = () => [...root.querySelectorAll('.save-status-indicator.error')].map((e) => e.textContent)

beforeEach(async () => {
  axios.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    const answer = { config, headers: {}, statusText: '' }
    if (config.method === 'get') {
      const data = config.url?.endsWith('/admin/oidc-providers') ? { providers: [], redirect_uri: '' } : {}
      return { ...answer, data, status: 200 }
    }
    throw new AxiosError('Request failed with status code 403', 'ERR_BAD_REQUEST', config, null, {
      ...answer,
      data: { error: REFUSAL },
      status: 403,
    })
  }
  auth.value = { is_admin: true, token: 'session', user: 'admin' }
  document.body.append(root)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() =>
    render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(AdminSettings, null))), root),
  )
  await settle()
})
afterEach(() => {
  render(null, root)
  root.remove()
})

it('a setting the server refuses to save shows the server’s text', async () => {
  act(() => void root.querySelector('#signup-mode')!.dispatchEvent(new Event('change', { bubbles: true })))
  await vi.waitFor(() => expect(errors()).toEqual([expect.stringContaining(REFUSAL)]))
})

it('so do the credentials of an integration', async () => {
  const save = [...root.querySelectorAll('button')].find((b) => b.textContent === 'Save Dropbox Credentials')!
  const field = save.parentElement!.querySelector('input')!
  field.value = 'client'
  act(() => void field.dispatchEvent(new Event('input', { bubbles: true })))
  act(() => save.click())
  await vi.waitFor(() => expect(errors()).toEqual([expect.stringContaining(REFUSAL)]))
})

it('the Last.fm key is saved when its field is left, not when the window loses the focus', async () => {
  const field = root.querySelector<HTMLInputElement>('#lastfm-api-key')!
  field.focus()
  field.value = 'key'
  act(() => void field.dispatchEvent(new Event('input', { bubbles: true })))
  act(() => void field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
  await settle()
  expect(errors()).toEqual([])
  act(() => field.blur())
  await vi.waitFor(() => expect(errors()).toEqual([expect.stringContaining(REFUSAL)]))
})

it('a Last.fm key typed while the one before is being saved stays', async () => {
  let saved: () => void = () => {}
  const get = axios.defaults.adapter as (config: InternalAxiosRequestConfig) => Promise<unknown>
  axios.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    if (config.method === 'get') return get(config) as never
    await new Promise<void>((resolve) => (saved = resolve))
    return { config, data: {}, headers: {}, status: 200, statusText: '' }
  }
  const field = root.querySelector<HTMLInputElement>('#lastfm-api-key')!
  const type = (text: string) => {
    field.focus()
    field.value = text
    act(() => void field.dispatchEvent(new Event('input', { bubbles: true })))
  }
  type('key')
  act(() => field.blur())
  await settle()
  type('newer')
  saved()
  await settle()
  expect(field.value).toBe('newer')
})
