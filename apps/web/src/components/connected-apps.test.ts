import { describe, expect, test } from 'vitest'

import { connectedAppAccess, disconnectConfirmMessage } from './connected-apps'

describe('connectedAppAccess', () => {
  test('is everything for an MCP client', () => {
    expect(connectedAppAccess(null)).toBe('Read and change all your data')
  })

  test('is what the scopes of an app allow, each thing once', () => {
    expect(connectedAppAccess(['profile', 'read:accounts', 'write:statuses'])).toBe(
      'See your name and picture. Publish, edit and delete posts as you',
    )
  })

  test('never reads as everything when an app has no scopes left', () => {
    expect(connectedAppAccess([])).toBe('')
  })
})

describe('disconnectConfirmMessage', () => {
  test('names the app', () => {
    expect(disconnectConfirmMessage('Comments')).toContain('Disconnect "Comments"?')
  })
})
