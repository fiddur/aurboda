import type { UserSettingsResponse } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { oauthConnectionState, syncStartText, syncStatusQueryKey } from './oauthSource'

describe('syncStartText', () => {
  test('says nothing for a started sync', () => {
    expect(syncStartText('syncing', 'Dropbox')).toBeNull()
    expect(syncStartText(undefined, 'Dropbox')).toBeNull()
  })

  test('explains a sync that did not start', () => {
    expect(syncStartText('already_syncing', 'Dropbox')).toBe('A sync is already running.')
    expect(syncStartText('not_connected', 'Dropbox')).toBe('Dropbox is not connected.')
  })
})

describe('syncStatusQueryKey', () => {
  test('names the query after the provider', () => {
    expect(syncStatusQueryKey('withings')).toEqual(['withingsSyncStatus'])
    expect(syncStatusQueryKey('dropbox')).toEqual(['dropboxSyncStatus'])
  })
})

describe('oauthConnectionState', () => {
  const settings = { dropbox_configured: true, dropbox_connected: false } as UserSettingsResponse

  test("reads the provider's own flags", () => {
    expect(oauthConnectionState(settings, 'dropbox')).toEqual({ isConfigured: true, isConnected: false })
  })

  test('is neither connected nor configured without settings or flags', () => {
    expect(oauthConnectionState(undefined, 'dropbox')).toEqual({ isConfigured: false, isConnected: false })
    expect(oauthConnectionState({} as UserSettingsResponse, 'dropbox')).toEqual({
      isConfigured: false,
      isConnected: false,
    })
  })
})
