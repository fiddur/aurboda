import type { CentralDb } from './central-db.ts'

export const ANY_PASSWORD_ONLY_TTL_MS = 60_000
const REFRESH_CONCURRENCY = 5

export interface PasswordOnlyAccountsDeps {
  store: Pick<
    CentralDb,
    | 'countPasswordOnlyAccounts'
    | 'getOidcProvider'
    | 'getPasswordLogin'
    | 'listOidcLinksForUser'
    | 'listUncountedPasskeyAccounts'
    | 'setPasskeyCount'
  >
  /** Every account on the server, as the admin's Users page lists them. */
  listUsers: () => Promise<string[]>
  /** Reads the account's own database. */
  countPasskeys: (username: string) => Promise<number>
  now?: () => number
  log?: Pick<Console, 'warn'>
}

export interface PasswordOnlyAccounts {
  /**
   * Stores the account's passkey count, after a passkey was added or deleted. One that cannot be
   * read leaves the account uncounted, so a later refresh counts it again.
   */
  recordPasskeyCount: (username: string) => Promise<void>
  /**
   * Counts the passkeys of every account not counted yet; one that fails stays uncounted. A call
   * while a refresh is running joins it.
   */
  refreshPasskeyCounts: () => Promise<void>
  /** Accounts whose only way in is a password. */
  countPasswordOnly: () => Promise<number>
  /** Whether any account has only a password, remembered for a minute. */
  anyPasswordOnly: () => Promise<boolean>
  /** Whether the account has a passkey or an enabled linked provider, read live. */
  hasOtherWayIn: (username: string) => Promise<boolean>
  /** A password its user knows and no other way in, read live. */
  isPasswordOnly: (username: string) => Promise<boolean>
}

export const createPasswordOnlyAccounts = ({
  store,
  listUsers,
  countPasskeys,
  now = Date.now,
  log = console,
}: PasswordOnlyAccountsDeps): PasswordOnlyAccounts => {
  let remembered: { any: boolean; at: number } | null = null

  const countPasswordOnly = async () => {
    const count = await store.countPasswordOnlyAccounts(await listUsers())
    remembered = { any: count > 0, at: now() }
    return count
  }

  const hasEnabledLink = async (username: string) => {
    const links = await store.listOidcLinksForUser(username)
    const ids = [...new Set(links.map((link) => link.provider_id))]
    const providers = await Promise.all(ids.map((id) => store.getOidcProvider(id)))
    return providers.some((provider) => provider?.enabled === true)
  }

  const hasOtherWayIn = async (username: string) => {
    const [passkeys, linked] = await Promise.all([countPasskeys(username), hasEnabledLink(username)])
    return passkeys > 0 || linked
  }

  const recordPasskeyCount = async (username: string) => {
    try {
      await store.setPasskeyCount(username, await countPasskeys(username))
    } catch (error) {
      await store.setPasskeyCount(username, null).catch((clearError: unknown) => {
        log.warn(`⚠️ Marking the passkeys of ${username} uncounted failed:`, clearError)
      })
      throw error
    } finally {
      remembered = null
    }
  }

  let refreshing: Promise<void> | null = null

  const sweepUncounted = async () => {
    const queue = await store.listUncountedPasskeyAccounts()
    const worker = async () => {
      for (let username = queue.shift(); username !== undefined; username = queue.shift()) {
        try {
          await recordPasskeyCount(username)
        } catch (error) {
          log.warn(`⚠️ Counting the passkeys of ${username} failed:`, error)
        }
      }
    }
    await Promise.all(Array.from({ length: REFRESH_CONCURRENCY }, worker))
  }

  return {
    anyPasswordOnly: async () => {
      if (remembered && now() - remembered.at < ANY_PASSWORD_ONLY_TTL_MS) return remembered.any
      return (await countPasswordOnly()) > 0
    },

    countPasswordOnly,

    hasOtherWayIn,

    isPasswordOnly: async (username) => {
      const [passwordLogin, other] = await Promise.all([
        store.getPasswordLogin(username),
        hasOtherWayIn(username),
      ])
      return passwordLogin && !other
    },

    recordPasskeyCount,

    refreshPasskeyCounts: () => {
      refreshing ??= sweepUncounted().finally(() => {
        refreshing = null
      })
      return refreshing
    },
  }
}
