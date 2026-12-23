import { describe, expect, test } from 'vitest'

import { clearedCredentials, credentialsStatus, typedCredentials } from './oauthAppCredentials'

describe('credentialsStatus', () => {
  test('is configured once both the client id and secret are stored', () => {
    expect(credentialsStatus([true, true])).toBe('Configured')
    expect(credentialsStatus([true, true, false])).toBe('Configured')
  })

  test('is partial with only one of them, and silent with neither', () => {
    expect(credentialsStatus([true, false])).toBe('Partially configured')
    expect(credentialsStatus([false, true])).toBe('Partially configured')
    expect(credentialsStatus([false, false, true])).toBeNull()
  })
})

describe('typedCredentials', () => {
  test('sends only the fields typed into', () => {
    expect(
      typedCredentials(['wahoo_client_id', 'wahoo_client_secret', 'wahoo_webhook_token'], {
        wahoo_client_id: 'fake-id',
        wahoo_client_secret: '',
      }),
    ).toEqual({ wahoo_client_id: 'fake-id' })
  })
})

describe('clearedCredentials', () => {
  test('removes every field', () => {
    expect(clearedCredentials(['dropbox_app_key', 'dropbox_app_secret'])).toEqual({
      dropbox_app_key: null,
      dropbox_app_secret: null,
    })
  })
})
