import { type ReadonlySignal, signal } from '@preact/signals'
import { partialMatchKey, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query'

import type { KeptQueries } from './kept-queries'
import type { ServerReach } from './server-reach'

import { LATEST_NOTIFICATIONS_KEY } from '../components/notification-keys'

/**
 * What is loaded around every page and never fills a form. The settings, which are too, count:
 * no query tells who shows it, and a page that is mounted once too often loses less than settings that are
 * overwritten with old ones.
 */
const NEVER_IN_A_FORM: readonly QueryKey[] = [['myPlan'], LATEST_NOTIFICATIONS_KEY, ['running-activities']]

export interface PageRenewalDeps {
  kept: Pick<KeptQueries, 'onFirstAnswer' | 'onlyKept'>
  reach: Pick<ServerReach, 'onBack' | 'reachable'>
  /** Something in the page is unsaved, or runs. */
  busy: () => boolean
  /** Runs `look` once what happens now is over. */
  later: (look: () => void) => void
}

export interface PageRenewal {
  /** Goes up each time the page is to be mounted anew. */
  round: ReadonlySignal<number>
  /** Another page was opened. */
  opened: () => void
  /** The person changed something in the page. */
  changed: () => void
  follow: (client: QueryClient) => () => void
}

/**
 * A form takes its state from the first data it gets. Where that was a kept copy, the page is mounted anew once the
 * server has answered, or the form would save the old values over newer ones.
 */
export const createPageRenewal = ({ busy, kept, later, reach }: PageRenewalDeps): PageRenewal => {
  const round = signal(0)
  let changed = false
  let due = false
  let looking = false

  const look = (client: QueryClient) => {
    looking = false
    if (!due || !reach.reachable.value) return
    const waits = client.getQueryCache().findAll({
      fetchStatus: 'fetching',
      predicate: (query) => counts(query) && kept.onlyKept(query),
      type: 'active',
    })
    if (waits.length > 0) return
    due = false
    if (!changed && !busy()) round.value += 1
  }

  const counts = (query: Query): boolean =>
    !NEVER_IN_A_FORM.some((key) => partialMatchKey(query.queryKey, key))

  const lookLater = (client: QueryClient) => {
    if (!due || looking) return
    looking = true
    later(() => look(client))
  }

  return {
    changed: () => {
      changed = true
    },
    follow: (client) => {
      const stops = [
        kept.onFirstAnswer((query) => {
          if (query.isActive() && counts(query)) due = true
          lookLater(client)
        }),
        // One that is waited for may also fail, or be left.
        client.getQueryCache().subscribe(() => lookLater(client)),
        // What is unsaved now is saved by the time the queries have their answers.
        reach.onBack(() => {
          changed ||= busy()
        }),
      ]
      return () => stops.forEach((stop) => stop())
    },
    opened: () => {
      changed = false
      due = false
    },
    round,
  }
}
