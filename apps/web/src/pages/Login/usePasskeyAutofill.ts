import { useEffect, useRef } from 'preact/hooks'

import { cancelPasskeyCeremony, loginWithPasskeyAutofill } from '../../state/auth'
import { PASSKEY_AUTOFILL_REFRESH_MS, PASSKEY_AUTOFILL_RETRY_MS } from '../../utils/login'

/**
 * Keeps a passkey offer in the sign-in field's autofill while `enabled`, renewed with fresh options
 * before the server's challenge expires. Starting another ceremony (the passkey button) aborts it;
 * `restart` brings it back after that one ends without signing in.
 */
export const usePasskeyAutofill = (
  enabled: boolean,
  { onSignedIn, onError }: { onSignedIn: () => void; onError: (message: string) => void },
) => {
  const handlers = useRef({ onError, onSignedIn })
  handlers.current = { onError, onSignedIn }
  const restartRef = useRef<() => void>(() => {})

  useEffect(() => {
    if (!enabled) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined

    const schedule = (ms: number) => {
      clearTimeout(timer)
      timer = setTimeout(() => void run(), ms)
    }

    const run = async () => {
      if (!active) return
      schedule(PASSKEY_AUTOFILL_REFRESH_MS)
      const result = await loginWithPasskeyAutofill()
      if (!active) return
      if (result.status === 'signed_in') {
        clearTimeout(timer)
        handlers.current.onSignedIn()
      } else if (result.status === 'cancelled') {
        schedule(PASSKEY_AUTOFILL_RETRY_MS)
      } else if (result.status === 'failed') {
        handlers.current.onError(result.error)
        schedule(PASSKEY_AUTOFILL_RETRY_MS)
      }
    }

    restartRef.current = () => schedule(0)
    void run()
    return () => {
      active = false
      clearTimeout(timer)
      restartRef.current = () => {}
      void cancelPasskeyCeremony()
    }
  }, [enabled])

  return { restart: () => restartRef.current() }
}
