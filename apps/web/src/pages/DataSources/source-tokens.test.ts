// @vitest-environment jsdom
import type { FunctionComponent } from 'preact'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiTokenErrorMessage: (_error: unknown, fallback: string) => fallback,
  createApiToken: vi.fn(),
  fetchDataSourcesOverview: async () => ({ sources: [] }),
  fetchProductivity: async () => ({ records: [] }),
  fetchUserSettings: async () => ({}),
  hasLocationsFromSource: async () => false,
  updateUserSettings: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/auth', () => ({ auth: { value: { token: 't' } } }))

import { ActivityWatchInstall } from '../../components/ActivityWatchInstall'
import { ActivityWatchDesktopSource } from './ActivityWatchDesktopSource'
import { LastFmSource } from './LastFmSource'
import { OwnTracksSource } from './OwnTracksSource'

const root = document.createElement('div')
let client: QueryClient

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))))
const open = async (page: FunctionComponent) => {
  act(() => render(h(QueryClientProvider, { client }, h(page, null)), root))
  await settle()
}
const click = async (label: string) => {
  const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  if (!button) throw new Error(`No button "${label}" in: ${root.textContent}`)
  act(() => button.click())
  await settle()
}
const InstallCommand = () => h(ActivityWatchInstall, { manualHref: '#manual-setup' })

beforeEach(() => {
  document.body.append(root)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  mocks.createApiToken.mockResolvedValue({ token: 'aur_pat_secret' })
})

afterEach(() => {
  act(() => render(null, root))
  vi.resetAllMocks()
})

describe('the token a setup page makes', () => {
  it.each<[string, FunctionComponent, string, { name: string; scopes: string[] }]>([
    [
      'OwnTracks',
      OwnTracksSource,
      'Create a token for OwnTracks',
      { name: 'OwnTracks', scopes: ['source:owntracks'] },
    ],
    [
      'scrobbling',
      LastFmSource,
      'Create a token for scrobbling',
      { name: 'Scrobbler', scopes: ['source:scrobbles'] },
    ],
    [
      'ActivityWatch, by hand',
      ActivityWatchDesktopSource,
      'Generate API Token',
      { name: 'ActivityWatch', scopes: ['source:activitywatch'] },
    ],
    [
      'ActivityWatch, the command',
      InstallCommand,
      'Show my command',
      { name: 'ActivityWatch', scopes: ['source:activitywatch'] },
    ],
  ])('%s: only for its own source, without an expiry', async (_name, page, label, body) => {
    client.setQueryData(['apiTokens'], [])
    await open(page)
    expect(mocks.createApiToken).not.toHaveBeenCalled()

    await click(label)
    expect(mocks.createApiToken.mock.calls).toEqual([[body]])
    expect(root.querySelector('.new-api-token, .aw-install-command')).not.toBeNull()
    // Settings, where the page links to, reads its list of tokens again.
    expect(client.getQueryState(['apiTokens'])?.isInvalidated).toBe(true)
  })
})
