import { notifyManager, type Query, useQueryClient } from '@tanstack/react-query'
import { useEffect, useReducer, useState } from 'preact/hooks'

import { API_URL } from '../config'
import { keptQueries } from '../state/kept'
import { isPageMissing } from '../state/missing-page'
import { serverReach } from '../state/server-reach'
import { offlineText, shownState } from './offline-notice'
import './PlanBanner.css'

const serverHost = (): string => new URL(API_URL, window.location.href).host

const useActiveQueries = (): Query[] => {
  const cache = useQueryClient().getQueryCache()
  const [, update] = useReducer((count: number) => count + 1, 0)
  useEffect(() => cache.subscribe(notifyManager.batchCalls(() => update(undefined))), [cache])
  return cache.findAll({ type: 'active' })
}

const Notice = ({ path }: { path: string }) => {
  const [trying, setTrying] = useState(false)
  const active = useActiveQueries()
  const shown = isPageMissing() ? 'waiting' : shownState(active, keptQueries.shownFrom.value, path)

  const tryAgain = async () => {
    setTrying(true)
    await serverReach.check()
    setTrying(false)
  }

  return (
    <div class="plan-banner plan-banner-info" role="status">
      <p class="plan-banner-text">{offlineText(serverHost(), shown, new Date())}</p>
      <button type="button" class="plan-banner-button" disabled={trying} onClick={() => void tryAgain()}>
        {trying ? 'Trying…' : 'Try again'}
      </button>
    </div>
  )
}

/** Says that the server cannot be reached, and how old what the page shows instead is. */
export const OfflineNotice = ({ path }: { path: string }) =>
  serverReach.reachable.value ? null : <Notice path={path} />
