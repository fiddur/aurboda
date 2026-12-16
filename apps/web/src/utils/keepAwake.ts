interface KeepAwakeBridge {
  set: (on: boolean) => void
}

declare global {
  interface Window {
    /** Installed by the Android app on the signed-in server's pages; keeps the screen on while set. */
    AurbodaKeepAwake?: KeepAwakeBridge
  }
}

interface WakeLockLike {
  request: (type: 'screen') => Promise<{ release: () => Promise<void> }>
}

interface VisibilityDoc {
  readonly visibilityState: string
  addEventListener: (type: 'visibilitychange', listener: () => void) => void
  removeEventListener: (type: 'visibilitychange', listener: () => void) => void
}

export interface KeepAwakeEnv {
  bridge?: KeepAwakeBridge
  wakeLock?: WakeLockLike
  doc: VisibilityDoc
}

const browserEnv = (): KeepAwakeEnv => ({
  bridge: window.AurbodaKeepAwake,
  doc: document,
  wakeLock: 'wakeLock' in navigator ? navigator.wakeLock : undefined,
})

const holdWakeLock = (wakeLock: WakeLockLike, doc: VisibilityDoc): (() => void) => {
  let sentinel: { release: () => Promise<void> } | undefined
  let active = true
  const request = () => {
    if (doc.visibilityState !== 'visible') return
    wakeLock
      .request('screen')
      .then((s) => {
        if (active) sentinel = s
        else void s.release().catch(() => undefined)
      })
      .catch(() => undefined)
  }
  request()
  doc.addEventListener('visibilitychange', request)
  return () => {
    active = false
    doc.removeEventListener('visibilitychange', request)
    void sentinel?.release().catch(() => undefined)
  }
}

/**
 * Keeps the screen on until the returned function is called. The Android app's bridge is preferred, since its
 * WebView is not known to support the Screen Wake Lock API; a wake lock is released by the browser when the page
 * is hidden, so it is asked for again each time the page is shown.
 */
export const keepScreenAwake = (env: KeepAwakeEnv = browserEnv()): (() => void) => {
  const { bridge, doc, wakeLock } = env
  if (bridge) {
    bridge.set(true)
    return () => bridge.set(false)
  }
  if (wakeLock) return holdWakeLock(wakeLock, doc)
  return () => undefined
}
