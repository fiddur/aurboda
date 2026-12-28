import { describe, expect, test } from 'vitest'

import { connectedAppAccess, disconnectConfirmMessage } from './connected-apps'

describe('connectedAppAccess', () => {
  test('is what the user chose for an MCP client', () => {
    expect(connectedAppAccess(null, false)).toBe('Read and change all your data')
    expect(connectedAppAccess(null, true)).toBe('Read and change all your data · Run this server')
    expect(connectedAppAccess(['read'], true)).toBe('Read all your data')
  })

  test('is what the scopes of an app allow, each thing once', () => {
    expect(connectedAppAccess(['profile', 'read:accounts', 'write:statuses'], true)).toBe(
      'See your name and picture. Publish, edit and delete posts as you',
    )
  })

  test('never reads as everything when no scope is known', () => {
    expect(connectedAppAccess([], true)).toBe('Limited access')
    expect(connectedAppAccess(['write:tomorrow'] as never, true)).toBe('Limited access')
  })
})

describe('disconnectConfirmMessage', () => {
  test('names the app', () => {
    expect(disconnectConfirmMessage('Comments')).toContain('Disconnect "Comments"?')
  })
})
