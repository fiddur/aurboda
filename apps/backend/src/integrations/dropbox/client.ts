/**
 * Dropbox OAuth (scoped, Full Dropbox: Wahoo writes to `/Apps/WahooFitness`, which an App-folder app
 * would never see) and the three file calls a sync pass needs. See docs/dropbox.md.
 */
import { clearDropboxCursor, getDropboxFolder, setDropboxAccountEmail } from '../../db/index.ts'
import {
  createOAuth2Client,
  defaultOAuth2ClientDeps,
  type OAuth2ClientDeps,
  type OAuth2CredentialGetter,
  oauthRedirectUri,
  postTokenForm,
} from '../../services/oauth2-client.ts'
import { readAtMost } from '../../services/read-at-most.ts'

export const DROPBOX_PROVIDER = 'dropbox'
const AUTHORIZE_URL = 'https://www.dropbox.com/oauth2/authorize'
const TOKEN_URL = 'https://api.dropboxapi.com/oauth2/token'
const API_BASE = 'https://api.dropboxapi.com/2'
const CONTENT_BASE = 'https://content.dropboxapi.com/2'
const REQUEST_TIMEOUT_MS = 30_000
/** Up to the 256 MB an activity file may have. */
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000
export const DROPBOX_SCOPES = ['files.metadata.read', 'files.content.read', 'account_info.read'] as const

/** The admin-configured Dropbox app (its app key and secret), or null when the server has none. */
export type DropboxCredentialGetter = OAuth2CredentialGetter

export interface DropboxFileEntry {
  '.tag': 'file'
  id: string
  name: string
  path_display?: string
  path_lower?: string
  size: number
}

export type DropboxEntry =
  | DropboxFileEntry
  | { '.tag': 'folder' | 'deleted'; name: string; path_lower?: string }

export interface DropboxListPage {
  cursor: string
  entries: DropboxEntry[]
  has_more: boolean
}

export interface DropboxApiError extends Error {
  status: number
  /** Dropbox's `error_summary`, e.g. `path/not_found/..`, or the OAuth `error` code. */
  summary: string
  /** A 429's `Retry-After`, in seconds. */
  retry_after_seconds?: number
}

export const isDropboxApiError = (error: unknown): error is DropboxApiError =>
  error instanceof Error && error.name === 'DropboxApiError'

const dropboxApiError = (status: number, summary: string, retryAfterSeconds?: number): DropboxApiError =>
  Object.assign(new Error(`Dropbox API ${status}${summary ? ` — ${summary}` : ''}`), {
    name: 'DropboxApiError',
    status,
    summary,
    ...(retryAfterSeconds !== undefined ? { retry_after_seconds: retryAfterSeconds } : {}),
  })

const OVERSIZED_DOWNLOAD = 'DropboxOversizedDownloadError'

/** A download that went on past the size Dropbox listed for the file. */
export const isOversizedDownload = (error: unknown): boolean =>
  error instanceof Error && error.name === OVERSIZED_DOWNLOAD

const oversizedDownload = (maxBytes: number): Error =>
  Object.assign(new Error(`Dropbox sent more than the ${maxBytes} bytes it listed`), {
    name: OVERSIZED_DOWNLOAD,
  })

/** Dropbox requires `Dropbox-API-Arg` to be JSON with every non-ASCII character escaped. */
export const dropboxApiArg = (value: unknown): string =>
  JSON.stringify(value).replaceAll(
    /[\u007f-\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )

/** Dropbox names the root `""`, not `/`. */
export const dropboxListPath = (folderPath: string): string => (folderPath === '/' ? '' : folderPath)

export interface DropboxClientDeps extends OAuth2ClientDeps {
  clearCursor: (user: string) => Promise<void>
  getStoredAccountEmail: (user: string) => Promise<string | null>
  setAccountEmail: (user: string, email: string | null) => Promise<void>
}

const errorSummaryOf = async (response: globalThis.Response): Promise<string> => {
  const text = await response.text().catch(() => '')
  try {
    const body = JSON.parse(text) as { error_summary?: unknown; error?: unknown }
    if (typeof body.error_summary === 'string') return body.error_summary
    if (typeof body.error === 'string') return body.error
  } catch {
    // Not JSON: the text itself is the best summary there is.
  }
  return text.slice(0, 200)
}

const retryAfterSecondsOf = (response: globalThis.Response): number | undefined => {
  const seconds = Number(response.headers.get('Retry-After') ?? '')
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined
}

const responseError = async (response: globalThis.Response): Promise<DropboxApiError> =>
  dropboxApiError(response.status, await errorSummaryOf(response), retryAfterSecondsOf(response))

export const dropboxRedirectUri = (apiBaseUrl: string): string =>
  oauthRedirectUri(apiBaseUrl, DROPBOX_PROVIDER)

export const dropboxClient = (
  getCredentials: DropboxCredentialGetter,
  apiBaseUrl: string,
  overrides: Partial<DropboxClientDeps> = {},
) => {
  const deps: DropboxClientDeps = {
    ...defaultOAuth2ClientDeps(),
    clearCursor: clearDropboxCursor,
    getStoredAccountEmail: async (user) => (await getDropboxFolder(user)).account_email,
    setAccountEmail: setDropboxAccountEmail,
    ...overrides,
  }

  const fetchWithTimeout =
    (timeoutMs: number): typeof fetch =>
    (input, init) =>
      deps.fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  const request = fetchWithTimeout(REQUEST_TIMEOUT_MS)
  const requestFile = fetchWithTimeout(DOWNLOAD_TIMEOUT_MS)

  const rpc = async <T>(path: string, token: string, body: unknown): Promise<T> => {
    const response = await request(`${API_BASE}${path}`, {
      body: body === null ? undefined : JSON.stringify(body),
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === null ? {} : { 'Content-Type': 'application/json' }),
      },
      method: 'POST',
    })
    if (!response.ok) throw await responseError(response)
    return (await response.json()) as T
  }

  const getAccountEmail = async (token: string): Promise<string | undefined> => {
    const account = await rpc<{ email?: unknown }>('/users/get_current_account', token, null)
    return typeof account.email === 'string' ? account.email : undefined
  }

  /**
   * A cursor lists the account it came from, so it is kept only when this is known to be the same one.
   * It is cleared before the email is stored: a failure leaves the next connection to clear it again.
   */
  const rememberAccount = async (user: string, token: string): Promise<void> => {
    const email = await getAccountEmail(token).catch(() => undefined)
    try {
      if (!email || email !== (await deps.getStoredAccountEmail(user))) await deps.clearCursor(user)
      await deps.setAccountEmail(user, email ?? null)
    } catch (error) {
      await deps.auditWarn(user, 'sync', 'The connected Dropbox account could not be stored', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const oauth = createOAuth2Client(
    {
      authorizeUrl: AUTHORIZE_URL,
      extraAuthorizeParams: { token_access_type: 'offline' },
      isRefusal: (error) => isDropboxApiError(error) && error.summary === 'invalid_grant',
      label: 'Dropbox',
      onConnected: (user, token) => rememberAccount(user, token.access_token),
      onDisconnected: (user) => deps.setAccountEmail(user, null),
      provider: DROPBOX_PROVIDER,
      revoke: async (token) => {
        await rpc('/auth/token/revoke', token, null)
      },
      scopeSeparator: ' ',
      scopes: DROPBOX_SCOPES,
      tokenRequest: (form) => postTokenForm(request, TOKEN_URL, form, responseError),
    },
    getCredentials,
    apiBaseUrl,
    deps,
  )

  return {
    ...oauth,

    listFolder(token: string, folderPath: string): Promise<DropboxListPage> {
      return rpc('/files/list_folder', token, {
        include_deleted: false,
        path: dropboxListPath(folderPath),
        recursive: true,
      })
    },

    listFolderContinue(token: string, cursor: string): Promise<DropboxListPage> {
      return rpc('/files/list_folder/continue', token, { cursor })
    },

    /** The file's bytes; fails once more than `maxBytes` have arrived. */
    async download(token: string, path: string, maxBytes: number): Promise<Uint8Array> {
      const response = await requestFile(`${CONTENT_BASE}/files/download`, {
        headers: { Authorization: `Bearer ${token}`, 'Dropbox-API-Arg': dropboxApiArg({ path }) },
        method: 'POST',
      })
      if (!response.ok) throw await responseError(response)
      return readAtMost(response, maxBytes, () => oversizedDownload(maxBytes))
    },

    getAccountEmail,
  }
}

export type DropboxClient = ReturnType<typeof dropboxClient>
