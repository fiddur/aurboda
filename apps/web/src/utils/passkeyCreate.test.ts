import { describe, expect, test, vi } from 'vitest'

import { createPasskey, embeddedPasskeyUnavailable } from './passkeyCreate'

const startRegistration = vi.fn(async () => ({ id: 'browser-credential' }))
vi.mock('@simplewebauthn/browser', () => ({ startRegistration }))

const appThatAnswers = (responseJson: string) => {
  const bridge = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    postMessage: (message: string) => {
      const { id } = JSON.parse(message) as { id: string }
      queueMicrotask(() => bridge.onmessage?.({ data: JSON.stringify({ id, response_json: responseJson }) }))
    },
  }
  return { AurbodaPasskey: bridge }
}

describe('createPasskey', () => {
  test('embedded in an app with the bridge, the app creates it', async () => {
    startRegistration.mockClear()
    await expect(createPasskey('{"challenge":"c"}', true, appThatAnswers('{"from":"app"}'))).resolves.toBe(
      '{"from":"app"}',
    )
    expect(startRegistration).not.toHaveBeenCalled()
  })

  test('in a browser, WebAuthn creates it even when an object of that name exists', async () => {
    startRegistration.mockClear()
    await expect(createPasskey('{"challenge":"c"}', false, appThatAnswers('{"from":"app"}'))).resolves.toBe(
      '{"id":"browser-credential"}',
    )
    expect(startRegistration).toHaveBeenCalledWith({ optionsJSON: { challenge: 'c' } })
  })

  test('embedded in an app without the bridge, WebAuthn is tried', async () => {
    startRegistration.mockClear()
    await expect(createPasskey('{"challenge":"c"}', true, {})).resolves.toBe('{"id":"browser-credential"}')
  })
})

describe('embeddedPasskeyUnavailable', () => {
  test('only an embedded page with neither the bridge nor WebAuthn has no way', () => {
    expect(embeddedPasskeyUnavailable(true, {})).toBe(true)
    expect(embeddedPasskeyUnavailable(true, { AurbodaPasskey: { postMessage: () => {} } })).toBe(false)
    expect(embeddedPasskeyUnavailable(true, { PublicKeyCredential: class {} })).toBe(false)
    expect(embeddedPasskeyUnavailable(false, {})).toBe(false)
  })
})
