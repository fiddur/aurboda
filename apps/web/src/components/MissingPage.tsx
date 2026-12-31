import type { ComponentType } from 'preact'

import { useEffect, useState } from 'preact/hooks'

import { useMissingPage } from '../state/missing-page'
import { serverReach } from '../state/server-reach'

export type OpenedPage<P> = { page: ComponentType<P> } | 'away' | 'broken'

/** Stands in for a page whose code could not be loaded, and is the page once it can. */
export const missingPage = <P extends object>(
  first: Exclude<OpenedPage<P>, object>,
  open: () => Promise<OpenedPage<P>>,
): ComponentType<P> => {
  let opened: OpenedPage<P> = first
  return function MissingPage(props: P) {
    const [shown, setShown] = useState(opened)
    const missing = typeof shown !== 'object'
    useMissingPage(missing)

    useEffect(() => {
      if (!missing) return
      const tryAgain = async () => {
        opened = await open()
        setShown(opened)
      }
      if (shown === 'away' && serverReach.reachable.value) void tryAgain()
      return serverReach.onBack(() => void tryAgain())
    }, [missing])

    if (typeof shown === 'object') return <shown.page {...props} />
    return (
      <div class="page">
        <p role="status">
          {shown === 'away'
            ? 'This page has not been opened on this device before, so it needs a connection. It opens by itself once there is one.'
            : 'This page could not be loaded. Reload to try again.'}
        </p>
      </div>
    )
  }
}
