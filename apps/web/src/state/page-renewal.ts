import { type ReadonlySignal, signal } from '@preact/signals'
import { partialMatchKey, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { AxiosError } from 'axios'

import type { KeptQueries } from './kept-queries'
import type { ServerReach } from './server-reach'

import { LATEST_NOTIFICATIONS_KEY } from '../components/notification-keys'

/**
 * What is loaded around every page and never fills a form. The settings, which are too, count:
 * no query tells who shows it, and a page that is mounted once too often loses less than settings that are
 * overwritten with old ones.
 */
const NEVER_IN_A_FORM: readonly QueryKey[] = [['myPlan'], LATEST_NOTIFICATIONS_KEY, ['running-activities']]

const counts = (query: Query): boolean => !NEVER_IN_A_FORM.some((key) => partialMatchKey(query.queryKey, key))

export const NOT_SAVED = 'Not saved, since this page shows an older version. Open it again to see the newest.'

export interface PageRenewalDeps {
  kept: Pick<KeptQueries, 'onFirstAnswer' | 'onlyKept'>
  reach: Pick<ServerReach, 'check' | 'onBack' | 'reachable'>
  /** Something in the page is unsaved, or runs. */
  busy: () => boolean
  /** Runs `look` once what happens now is over. */
  later: (look: () => void) => void
  /** Asks the person whether to save from a page that may show an older version. */
  askToReplace: () => boolean
}

/** A page from when it was opened, or mounted anew, until the next. */
export interface PageVisit {
  changed: boolean
  /** It is to be mounted anew once nothing of it is waited for. */
  due: boolean
  /** The queries it has shown only a kept copy of. */
  kept: Set<Query>
  /** The server had something else for one of them, and the page still holds the copy. */
  outdated: boolean
  /** The person chose not to save, and has done nothing since. */
  refused: boolean
}

export interface PageRenewal {
  /** Goes up each time the page is to be mounted anew. */
  round: ReadonlySignal<number>
  /** Another page was opened. */
  opened: () => void
  /** The person changed something in the page. */
  changed: () => void
  /** The person clicked or typed, so a save may ask again. */
  acted: () => void
  /** The page as it is now, for a change that is made now and may be sent when another one is open. */
  visit: () => PageVisit
  /** Rejects where a save from the page would replace what the server has with what was made from an older copy. */
  mayReplace: (page: PageVisit) => Promise<void>
  follow: (client: QueryClient) => () => void
}

const newVisit = (kept: Iterable<Query> = []): PageVisit => ({
  changed: false,
  due: false,
  kept: new Set(kept),
  outdated: false,
  refused: false,
})

/**
 * A form takes its state from the first data it gets, and a list is saved whole. Where that was a kept copy, the page
 * is mounted anew once the server has answered with something else, and until then, or if the person has changed
 * something and the page stays, a save asks first: it would replace newer values with old ones.
 */
export const createPageRenewal = ({
  askToReplace,
  busy,
  kept,
  later,
  reach,
}: PageRenewalDeps): PageRenewal => {
  const round = signal(0)
  let client: QueryClient | undefined
  let page = newVisit()
  let looking = false

  const onlyKept = (query: Query) => counts(query) && kept.onlyKept(query)

  const showing = (): Query[] =>
    client?.getQueryCache().findAll({ predicate: onlyKept, type: 'active' }) ?? []

  const look = () => {
    looking = false
    if (!page.due || !reach.reachable.value) return
    if (showing().some((query) => query.state.fetchStatus === 'fetching')) return
    page.due = false
    if (page.changed || busy()) return
    page = newVisit()
    round.value += 1
  }

  const lookLater = () => {
    if (!page.due || looking) return
    looking = true
    later(look)
  }

  const mayReplace = async (from: PageVisit): Promise<void> => {
    const unanswered = () => [...from.kept].filter(kept.onlyKept)
    if (unanswered().length > 0) {
      const waitedFor = new Set(unanswered())
      const stop = kept.onFirstAnswer((query, differs) => {
        from.outdated ||= differs && waitedFor.has(query)
      })
      if (await reach.check()) {
        await client?.refetchQueries({ predicate: (query) => waitedFor.has(query) }, { cancelRefetch: false })
      }
      stop()
      if (!reach.reachable.value) throw new AxiosError('Network Error', AxiosError.ERR_NETWORK)
    }
    if (!from.outdated && unanswered().length === 0) return
    if (from.refused || !askToReplace()) {
      from.refused = true
      throw new Error(NOT_SAVED)
    }
    from.outdated = false
    from.kept.clear()
  }

  return {
    acted: () => {
      page.refused = false
    },
    changed: () => {
      page.changed = true
    },
    follow: (followed) => {
      client = followed
      const stops = [
        kept.onFirstAnswer((query, differs) => {
          if (!page.kept.delete(query) || !differs) return
          page.outdated = true
          page.due = true
          lookLater()
        }),
        // One that is waited for may also fail, or be left.
        followed.getQueryCache().subscribe(({ query, type }) => {
          // The page went on to other data, such as the next day's: nothing answers this one any more.
          if (type === 'removed') page.kept.delete(query)
          else if (query.isActive() && onlyKept(query)) page.kept.add(query)
          lookLater()
        }),
        // What is unsaved now is saved by the time the queries have their answers.
        reach.onBack(() => {
          page.changed ||= busy()
        }),
      ]
      return () => stops.forEach((stop) => stop())
    },
    mayReplace,
    opened: () => {
      page = newVisit(showing())
    },
    round,
    visit: () => page,
  }
}
