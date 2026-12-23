import type { UserSettingsResponse } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { oauthConnectionState, syncStartText, syncStatusQueryKey } from './oauthSource'

describe('syncStartText', () => {
  test('says nothing for a started sync', () => {
    expect(syncStartText('syncing', 'Wahoo')).toBeNull()
    expect(syncStartText(undefined, 'Wahoo')).toBeNull()
  })

  test.each(['Dropbox', 'Wahoo'])('explains a %s sync that did not start', (providerName) => {
    expect(syncStartText('already_syncing', providerName)).toBe('A sync is already running.')
    expect(syncStartText('not_connected', providerName)).toBe(`${providerName} is not connected.`)
  })
})

describe('syncStatusQueryKey', () => {
  test('names the query after the provider', () => {
    expect(syncStatusQueryKey('withings')).toEqual(['withingsSyncStatus'])
    expect(syncStatusQueryKey('dropbox')).toEqual(['dropboxSyncStatus'])
  })
})

describe('oauthConnectionState', () => {
  const settings = { wahoo_configured: true, wahoo_connected: false } as UserSettingsResponse

  test("reads the provider's own flags", () => {
    expect(oauthConnectionState(settings, 'wahoo')).toEqual({ isConfigured: true, isConnected: false })
  })

  test('is neither connected nor configured without settings or flags', () => {
    expect(oauthConnectionState(undefined, 'wahoo')).toEqual({ isConfigured: false, isConnected: false })
    expect(oauthConnectionState({} as UserSettingsResponse, 'wahoo')).toEqual({
      isConfigured: false,
      isConnected: false,
    })
    expect(oauthConnectionState(settings, 'dropbox')).toEqual({ isConfigured: false, isConnected: false })
  })
})
