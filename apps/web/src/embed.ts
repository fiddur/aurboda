/**
 * Support for running the web app embedded inside the native Android app's
 * WebView. The native shell loads pages with `?embed=1` and exposes an auth
 * bridge (`window.AurbodaNative`) so the WebView shares the app's bearer token
 * without a second login. In embed mode the web chrome (header/sidebar/footer)
 * is hidden because the native app supplies navigation — see AppShell.
 */

declare global {
  interface Window {
    /** Bridge injected by the Android app's WebView (see EmbeddedWebScreen.kt). */
    AurbodaNative?: { getAuth?: () => string | null }
    /** Page-to-app token hand-back, injected by the Android app for its server's origin only (see WebAuthHandback.kt). */
    AurbodaAuthHandback?: { postMessage: (message: string) => void }
    /** Page-to-app provider sign-in requests, injected by the Android app for its server's origin only (see WebNativeOidc.kt). */
    AurbodaOidc?: { postMessage: (message: string) => void }
  }
}

const EMBED_QUERY_KEY = 'embed'
const EMBED_STORAGE_KEY = 'aurboda_embed'

/**
 * Pure: is this an embedded (native WebView) session? The native app appends
 * `?embed=1` on the initial load; `stored` carries a previously-detected flag so
 * the mode survives client-side navigation that drops the query string.
 */
export function computeEmbedded(search: string, stored: string | null): boolean {
  const params = new URLSearchParams(search)
  if (params.get(EMBED_QUERY_KEY) === '1') return true
  return stored === '1'
}

let embeddedCache: boolean | undefined

/**
 * Whether the web app is running inside the Android app's WebView. Detected once
 * from the initial URL and persisted to sessionStorage so it holds across
 * client-side navigation.
 */
export function isEmbedded(): boolean {
  if (embeddedCache !== undefined) return embeddedCache
  const stored = sessionStorage.getItem(EMBED_STORAGE_KEY)
  const embedded = computeEmbedded(window.location.search, stored)
  if (embedded) sessionStorage.setItem(EMBED_STORAGE_KEY, '1')
  embeddedCache = embedded
  return embedded
}

const STORE_QUERY_KEY = 'store'
const STORE_STORAGE_KEY = 'aurboda_store'
const PLAY_STORE = 'play'

/**
 * Pure: is this page embedded in the Google Play build of the app? That build
 * appends `store=play` next to `embed=1`; `stored` keeps it across client-side
 * navigation, like the embed flag.
 */
export function computePlayStoreBuild(search: string, stored: string | null): boolean {
  const params = new URLSearchParams(search)
  if (params.get(STORE_QUERY_KEY) === PLAY_STORE) return true
  return stored === PLAY_STORE
}

let playStoreCache: boolean | undefined

/**
 * Whether the page runs in the Google Play build, where Play's payments policy
 * forbids pointing at payment outside Play: prices and Pay links are left out.
 */
export function isPlayStoreBuild(): boolean {
  if (playStoreCache !== undefined) return playStoreCache
  const stored = sessionStorage.getItem(STORE_STORAGE_KEY)
  const playStore = computePlayStoreBuild(window.location.search, stored)
  if (playStore) sessionStorage.setItem(STORE_STORAGE_KEY, PLAY_STORE)
  playStoreCache = playStore
  return playStore
}

export interface EmbedAuth {
  user?: string
  token?: string
  is_admin?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Pure: parse the JSON handed over by the native auth bridge into an auth state.
 * Returns null for missing/malformed input or a payload without a token, so
 * callers fall back to browser-stored credentials.
 */
export function parseNativeAuth(raw: string | null | undefined): EmbedAuth | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  const { token, user, is_admin } = parsed
  if (typeof token !== 'string' || token === '') return null
  return {
    is_admin: typeof is_admin === 'boolean' ? is_admin : undefined,
    token,
    user: typeof user === 'string' ? user : undefined,
  }
}

/** The window event the Android app dispatches when the payload behind `getAuth()` has changed. */
export const NATIVE_AUTH_EVENT = 'aurboda-native-auth'

export function readNativeAuth(): EmbedAuth | null {
  const bridge = window.AurbodaNative
  if (!bridge?.getAuth) return null
  try {
    return parseNativeAuth(bridge.getAuth())
  } catch {
    return null
  }
}

/**
 * Embedded, auth lives in memory only, seeded from the bridge: a stale token in this WebView's
 * localStorage must not sign a logged-out page in, and a crafted `?embed=1` link in a browser must
 * not overwrite the browser's stored session.
 */
export function initialAuth(embedded: boolean, native: EmbedAuth | null, saved: string | null): EmbedAuth {
  if (embedded) return native ?? {}
  if (!saved) return {}
  try {
    const parsed: unknown = JSON.parse(saved)
    return isRecord(parsed) ? (parsed as EmbedAuth) : {}
  } catch {
    return {}
  }
}

/** Must match `AUTH_HANDBACK_BRIDGE` in the Android app's `WebAuthHandback.kt`. */
export const AUTH_HANDBACK_BRIDGE = 'AurbodaAuthHandback'

export function canHandBackAuth(target: Pick<Window, 'AurbodaAuthHandback'> = window): boolean {
  return typeof target.AurbodaAuthHandback?.postMessage === 'function'
}

/** Hands a new session token to the Android app; false when there is no app to take it. */
export function handBackAuthToNative(
  token: string,
  target: Pick<Window, 'AurbodaAuthHandback'> = window,
): boolean {
  const bridge = target.AurbodaAuthHandback
  if (typeof bridge?.postMessage !== 'function') return false
  try {
    bridge.postMessage(JSON.stringify({ token }))
    return true
  } catch {
    return false
  }
}

/** Must match `NATIVE_OIDC_BRIDGE` in the Android app's `WebNativeOidc.kt`. */
export const NATIVE_OIDC_BRIDGE = 'AurbodaOidc'

/**
 * A provider sign-in the app runs itself, in a browser tab, keeping the verifier: a link (signed-in
 * pages) or a signup (the logged-out signup page).
 */
export type NativeOidcRequest =
  | { action: 'link'; provider_id: string; login_hint?: string }
  | { action: 'signup'; provider_id: string; invitation?: string; login_hint?: string }

export function canStartNativeOidc(target: Pick<Window, 'AurbodaOidc'> = window): boolean {
  return typeof target.AurbodaOidc?.postMessage === 'function'
}

/** Asks the Android app to run a provider sign-in; false when there is no app to take it. */
export function startNativeOidc(
  request: NativeOidcRequest,
  target: Pick<Window, 'AurbodaOidc'> = window,
): boolean {
  const bridge = target.AurbodaOidc
  if (typeof bridge?.postMessage !== 'function') return false
  try {
    bridge.postMessage(JSON.stringify(request))
    return true
  } catch {
    return false
  }
}
