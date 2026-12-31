import { type ReadonlySignal, signal } from '@preact/signals'
import {
  hashKey,
  type Query,
  type QueryClient,
  type QueryFunctionContext,
  type QueryKey,
  type QueryPersister,
} from '@tanstack/react-query'

import type { KeptAnswer, KeptAnswers } from './kept-answers'
import type { ServerReach } from './server-reach'

import { sameData } from '../utils/sameData'
import { isUnreachable } from './server-reach'

declare module '@tanstack/react-query' {
  interface Register {
    queryMeta: {
      /** Never kept, nor shown from a kept copy. */
      keep?: false
      /**
       * The key a copy is kept under instead of the query's own: for a window that moves with today, the query key
       * without its dates and with what tells the windows apart. The last window loaded then stands in for today's.
       */
      kept_as?: QueryKey
    }
  }
}

/** How long a request may take before the server is asked whether it is there at all. */
export const SILENCE_MS = 8_000
/** A database that does not even say that it failed must not hold up the error. */
const READ_WAIT_MS = 2_000
/** A change writes what it hopes for into a query as it is sent. */
const SAME_MOMENT_MS = 1_000

/**
 * First key elements of what is never kept: the server's administration, what grants access, what is asked while
 * typing, and what is only true at the moment it is asked.
 */
export const NOT_KEPT: ReadonlySet<string> = new Set([
  'adminFederationDeliveryFailures',
  'adminOidcProviders',
  'adminPublicTagBlocks',
  'adminPublicTagHidden',
  'adminRelays',
  'adminSettings',
  'adminSignInSettings',
  'adminUserUsage',
  'adminUsers',
  'apiTokens',
  'archiveImportItems',
  'archiveImports',
  'article-export',
  'article-preview',
  'auditLog',
  'challengePreview',
  'connectedApps',
  'dashboard-share-preview',
  'exercise-share-preview',
  'exploreCorrelation',
  'goalPreview',
  'healthBridgeDevices',
  'importJobs',
  'mergeFoodItemPreview',
  'myEmail',
  'nextcloudLoginPoll',
  'oidcLinks',
  'oidcProviders',
  'passkeys',
  'push',
  'recipeIngredients',
  'recipePreview',
  'recipeSearch',
  'screentime-recategorization',
  'session',
  'share-preview',
])

/** The `meta` of a list that is asked for again with every word typed into its search. */
export const keptUnlessSearched = (search: string | undefined): { keep?: false } =>
  search ? { keep: false } : {}

export interface KeptQueriesDeps {
  reach: Pick<ServerReach, 'check' | 'onBack' | 'reachable'>
  answers: Pick<KeptAnswers, 'read' | 'remove' | 'write'>
  /** Whose answers may be kept and shown now; undefined when nobody is signed in. */
  user: () => string | undefined
}

type FirstAnswerListener = (query: Query, differs: boolean) => void

export interface KeptQueries {
  persister: QueryPersister
  /** The same for a request outside TanStack Query. `gone` is aborted when what it gave is no longer shown. */
  withKept: <T>(key: QueryKey, run: () => Promise<T>, gone?: AbortSignal) => Promise<T>
  /** Keeps what the server answered to a save under the key that `withKept` loads it with. */
  keep: (key: QueryKey, data: unknown) => void
  /** The hashes of the queries that show a kept copy, with when the server gave it. */
  shownFrom: ReadonlySignal<ReadonlyMap<string, number>>
  /**
   * Whether all that the page ever got for this query is a kept copy. Not so for one that the server answered before
   * it was lost.
   */
  onlyKept: (query: Query) => boolean
  /** Calls `listener` when the server answers a query that was `onlyKept` until then, with whether it says otherwise. */
  onFirstAnswer: (listener: FirstAnswerListener) => () => void
  /** Whether a query shows a kept copy now. Read while rendering, it renders again when that changes. */
  showsKept: (key: QueryKey) => boolean
  /**
   * Deletes the kept copies that are shown now, and loads what shows them again. Returns whether there were any. For
   * a page that cannot show one: an older version of the app may have kept it.
   */
  forgetShown: () => boolean
  /** Follows `client`'s queries, and loads what shows a kept copy again once the server answers. */
  follow: (client: QueryClient) => () => void
  /** The account changed: nothing is shown from a kept copy any more. */
  drop: () => void
}

/** `first`: read from the store for a query that had nothing else. */
type Copy = KeptAnswer & { first?: boolean }
type Outcome = { data: unknown; kept?: undefined } | { kept: Copy }

/** What a copy of the query is kept under; undefined when it is not to be kept. */
export const keptKey = ({ meta, queryKey }: Pick<Query, 'meta' | 'queryKey'>): string | undefined => {
  if (meta?.keep === false || NOT_KEPT.has(String(queryKey[0]))) return undefined
  // Marked, since such a key without its dates can be the key of another query.
  return meta?.kept_as ? `latest:${hashKey(meta.kept_as)}` : hashKey(queryKey)
}

const newer = (a: KeptAnswer | undefined, b: KeptAnswer | undefined): KeptAnswer | undefined => {
  if (!a || !b) return a ?? b
  return b.saved_at > a.saved_at ? b : a
}

/**
 * Lets a kept copy of an answer stand in while the server cannot be reached. The server always comes first: a copy
 * is looked for only once a request got no answer and the server gives none to anything else either.
 */
export const createKeptQueries = ({ answers, reach, user: currentUser }: KeptQueriesDeps): KeptQueries => {
  const shownFrom = signal<ReadonlyMap<string, number>>(new Map())
  /** What the server last gave each query of this page. Unlike the query's data it holds no unsaved change. */
  const given = new WeakMap<Query, KeptAnswer>()
  /** What a save has put in a query since then. */
  const savedSince = new WeakMap<Query, KeptAnswer>()
  const latestRun = new WeakMap<Query, object>()
  const landing = new WeakMap<Query, Copy>()
  const onlyKept = new WeakSet<Query>()
  const firstAnswerListeners = new Set<FirstAnswerListener>()
  /** Queries that a page has put data in itself, with the account it did so for, until that is kept or not. */
  const byHand = new Map<Query, string>()
  /** What `withKept` gave a kept copy for that is still shown. */
  const stoodIn = new Set<string>()
  let followed: QueryClient | undefined

  const mark = (hash: string, savedAt: number | undefined) => {
    if (shownFrom.value.get(hash) === savedAt) return
    const next = new Map(shownFrom.value)
    if (savedAt === undefined) next.delete(hash)
    else next.set(hash, savedAt)
    shownFrom.value = next
  }

  const readKept = async (user: string, key: string): Promise<KeptAnswer | undefined> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const tooLong = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), READ_WAIT_MS)
    })
    const kept = await Promise.race([answers.read(user, key), tooLong])
    clearTimeout(timer)
    return currentUser() === user ? kept : undefined
  }

  const answerOrCopy = async (
    user: string,
    ask: () => unknown,
    findCopy: () => Promise<Copy | undefined>,
  ): Promise<Outcome> => {
    if (!reach.reachable.value) {
      const kept = await findCopy()
      if (kept) return { kept }
    }
    let silence: ReturnType<typeof setTimeout> | undefined
    const copyAfterSilence = new Promise<Outcome>((resolve) => {
      silence = setTimeout(async () => {
        const kept = await findCopy()
        if (kept && !(await reach.check()) && currentUser() === user) resolve({ kept })
      }, SILENCE_MS)
    })
    const answer = (async (): Promise<Outcome> => {
      try {
        return { data: await ask() }
      } catch (error) {
        clearTimeout(silence)
        const lost = isUnreachable(error) && !(reach.reachable.value && (await reach.check()))
        const kept = lost ? await findCopy() : undefined
        if (!kept) throw error
        return { kept }
      } finally {
        clearTimeout(silence)
      }
    })()
    return Promise.race([answer, copyAfterSilence])
  }

  const write = (user: string, key: string, data: unknown) => {
    if (data !== undefined && currentUser() === user) answers.write(user, key, data)
  }

  /** Whether a change was sent just as the query got its data, which is then what that change hopes for. */
  const changedWith = (query: Query, client: QueryClient, status: 'error' | 'pending'): boolean =>
    client
      .getMutationCache()
      .getAll()
      .some(
        ({ state }) =>
          state.status === status &&
          Math.abs(query.state.dataUpdatedAt - state.submittedAt) <= SAME_MOMENT_MS,
      )

  /** The newest that the server is known to have had, without what a change only hopes for. */
  const known = (query: Query): KeptAnswer | undefined => savedSince.get(query) ?? given.get(query)

  /** What a save put in a query is what the server has now, so the kept copy follows once no change is under way. */
  const keepByHand = (client: QueryClient) => {
    for (const [query, user] of byHand) {
      if (changedWith(query, client, 'pending')) continue
      byHand.delete(query)
      const key = keptKey(query)
      const { data, dataUpdatedAt } = query.state
      if (key === undefined || changedWith(query, client, 'error')) continue
      // A change that failed puts back what was there, which is no newer for that.
      if (sameData(known(query)?.data, data)) continue
      savedSince.set(query, { data, saved_at: dataUpdatedAt })
      write(user, key, data)
    }
  }

  const noteByHand = (query: Query, client: QueryClient) => {
    const user = currentUser()
    if (user === undefined) return
    byHand.set(query, user)
    // A page may write what it hopes for just before it sends the change.
    setTimeout(() => keepByHand(client))
  }

  /**
   * What the page itself holds: the query's data where a save has put the server's answer in it since the query was
   * last answered, but not where it holds what a change that failed, or is still under way, only hoped for.
   */
  const heldBy = (query: Query, client: QueryClient): KeptAnswer | undefined => {
    const own = known(query)
    const { data, dataUpdatedAt } = query.state
    if (data === undefined || (own && sameData(own.data, data))) return own
    const unsaved = changedWith(query, client, 'pending') || changedWith(query, client, 'error')
    return unsaved ? own : { data, saved_at: dataUpdatedAt }
  }

  const copyFor = async (
    query: Query,
    client: QueryClient,
    user: string,
    key: string,
  ): Promise<Copy | undefined> => {
    if (currentUser() !== user) return undefined
    const held = heldBy(query, client)
    if (given.has(query)) return held
    const copy = newer(held, await readKept(user, key))
    // What a page starts with as loaded at 0 is a copy of its own (the dashboard's), no answer either.
    return copy && (copy !== held || copy.saved_at === 0) ? { ...copy, first: true } : held
  }

  const persister = async (
    queryFn: (context: QueryFunctionContext) => unknown,
    context: QueryFunctionContext,
    query: Query,
  ): Promise<unknown> => {
    const run = {}
    latestRun.set(query, run)
    landing.delete(query)
    const user = currentUser()
    const key = keptKey(query)
    if (user === undefined || key === undefined) return queryFn(context)

    const outcome = await answerOrCopy(
      user,
      () => queryFn(context),
      () => copyFor(query, context.client, user, key),
    )
    if (!outcome.kept) {
      // A run that another has replaced may have been answered before what was saved since.
      if (latestRun.get(query) === run) write(user, key, outcome.data)
      return outcome.data
    }
    if (latestRun.get(query) === run) landing.set(query, outcome.kept)
    return outcome.kept.data
  }

  const isLeftBehind = (query: Query): boolean =>
    onlyKept.has(query) && query.getObserversCount() === 0 && query.state.fetchStatus === 'idle'

  /** A page opened later must not start from what is only kept, so what no page shows of that goes. */
  const reload = (client: QueryClient, wanted: (query: Query) => boolean) => {
    client.removeQueries({ predicate: (query) => wanted(query) && isLeftBehind(query) })
    void client.refetchQueries({ predicate: wanted, type: 'active' }, { cancelRefetch: false })
    void client.invalidateQueries({ predicate: wanted, refetchType: 'none', type: 'inactive' })
  }

  const settle = (client: QueryClient, query: Query) => {
    const kept = landing.get(query)
    const before = given.get(query)
    landing.delete(query)
    savedSince.delete(query)
    given.set(query, { data: query.state.data, saved_at: kept?.saved_at ?? query.state.dataUpdatedAt })
    mark(query.queryHash, kept?.saved_at)
    if (!kept) {
      if (!onlyKept.delete(query)) return
      const differs = !sameData(before?.data, query.state.data)
      for (const listener of firstAnswerListeners) listener(query, differs)
      return
    }
    if (kept.first) onlyKept.add(query)
    query.setState({ dataUpdatedAt: kept.saved_at })
    // The server came back while the copy was being looked up, so nothing else will load this one again.
    if (reach.reachable.value) setTimeout(() => reload(client, (other) => other === query))
  }

  return {
    drop: () => {
      shownFrom.value = new Map()
      byHand.clear()
      stoodIn.clear()
    },
    follow: (client) => {
      followed = client
      const stopFollowing = client.getQueryCache().subscribe((event) => {
        const { query } = event
        if (event.type === 'removed') {
          byHand.delete(query)
          return mark(query.queryHash, undefined)
        }
        if (event.type !== 'updated' || event.action.type !== 'success') return
        // A page may still hold a query of the account before, which the cache has let go.
        if (client.getQueryCache().get(query.queryHash) !== query) return
        if (event.action.manual) return noteByHand(query, client)
        byHand.delete(query)
        settle(client, query)
      })
      const stopFollowingChanges = client.getMutationCache().subscribe((event) => {
        if (event.type !== 'updated') return
        if (event.action.type === 'success' || event.action.type === 'error') keepByHand(client)
      })
      const stopListening = reach.onBack(() =>
        reload(client, (query) => shownFrom.value.has(query.queryHash) || query.state.status === 'error'),
      )
      return () => {
        stopFollowing()
        stopFollowingChanges()
        stopListening()
      }
    },
    forgetShown: () => {
      const user = currentUser()
      if (user === undefined) return false
      const shown = new Set(
        followed?.getQueryCache().findAll({
          predicate: (query) => shownFrom.value.has(query.queryHash),
          type: 'active',
        }),
      )
      const keys = [...[...shown].map(keptKey), ...stoodIn]
      if (keys.length === 0) return false
      stoodIn.clear()
      for (const key of keys) if (key !== undefined) void answers.remove(user, key)
      for (const query of shown) {
        given.delete(query)
        savedSince.delete(query)
        onlyKept.delete(query)
        landing.delete(query)
        mark(query.queryHash, undefined)
      }
      void followed?.resetQueries({ predicate: (query) => shown.has(query) })
      return true
    },
    keep: (key, data) => {
      const user = currentUser()
      if (user !== undefined) write(user, hashKey(key), data)
    },
    onFirstAnswer: (listener) => {
      firstAnswerListeners.add(listener)
      return () => void firstAnswerListeners.delete(listener)
    },
    onlyKept: (query) => onlyKept.has(query),
    persister: persister as QueryPersister,
    shownFrom,
    showsKept: (key) => shownFrom.value.has(hashKey(key)),
    withKept: async <T>(key: QueryKey, run: () => Promise<T>, gone?: AbortSignal): Promise<T> => {
      const user = currentUser()
      if (user === undefined) return run()
      const hash = hashKey(key)
      const outcome = await answerOrCopy(user, run, () => readKept(user, hash))
      if (!outcome.kept) {
        stoodIn.delete(hash)
        write(user, hash, outcome.data)
      } else if (!gone?.aborted) {
        stoodIn.add(hash)
        gone?.addEventListener('abort', () => stoodIn.delete(hash), { once: true })
      }
      return (outcome.kept ? outcome.kept.data : outcome.data) as T
    },
  }
}
