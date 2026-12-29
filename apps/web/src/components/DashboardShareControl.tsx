import type { DashboardVisibility, SharedDashboard } from '@aurboda/api-spec'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'preact/hooks'

import { hasPeriodLock } from '../pages/Dashboards/periodLock'
import { apiErrorMessage, updateSharedDashboard } from '../state/api'
import { patchCachedSharedDashboard } from '../state/sharedDashboardsCache'
import { CopyLinkButton } from './ShareControls'
import { DASHBOARD_VISIBILITY_OPTIONS, VisibilitySelector } from './VisibilitySelector'
import './DashboardShareControl.css'

/** Who can see the owner's dashboard, changed in a small panel, and its link once others can open it. */
export function DashboardShareControl({ share, username }: { share: SharedDashboard; username: string }) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()

  const change = useMutation({
    // One at a time and in order, since the arrow keys save every option they pass.
    scope: { id: `dashboard-visibility-${share.id}` },
    mutationFn: (visibility: DashboardVisibility) => updateSharedDashboard(share.id, { visibility }),
    // The save may have gone through with only its answer lost.
    onError: () => void queryClient.invalidateQueries({ queryKey: ['sharedDashboards'] }),
    onSuccess: async ({ visibility }) => {
      await patchCachedSharedDashboard(queryClient, share.id, { visibility })
      void queryClient.invalidateQueries({ queryKey: ['sharedDashboards'] })
      void queryClient.invalidateQueries({ queryKey: ['publicProfile', username] })
      // Not refetched here: this page waits for the same query, and one that has no data yet (a private
      // dashboard) goes back to loading, which would take the board down in the middle of an edit.
      void queryClient.invalidateQueries({
        queryKey: ['publicResource', username, share.slug],
        refetchType: 'none',
      })
    },
  })

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      buttonRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const label = DASHBOARD_VISIBILITY_OPTIONS.find((o) => o.value === share.visibility)?.label

  return (
    <>
      <div class="dashboard-share" ref={rootRef}>
        <button
          ref={buttonRef}
          type="button"
          class="btn-secondary dashboard-share-button"
          aria-label={`Visibility: ${label}`}
          aria-expanded={open}
          aria-controls={panelId}
          title="Who can see this dashboard"
          onClick={() => setOpen((v) => !v)}
        >
          {label}
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
        {open && (
          <div id={panelId} class="dashboard-share-panel" role="group" aria-label="Visibility">
            <VisibilitySelector
              name={`dashboard-share-visibility-${share.id}`}
              legend="Who can see it"
              options={DASHBOARD_VISIBILITY_OPTIONS}
              value={change.isPending ? change.variables : share.visibility}
              onChange={(visibility) => change.mutate(visibility)}
            />
            {change.isError && (
              <p class="dashboard-share-error" role="alert">
                {apiErrorMessage(change.error, 'Could not change who can see it. Please try again.')}
              </p>
            )}
            {hasPeriodLock(share) && <a href="/dashboards">Choose which periods visitors see</a>}
          </div>
        )}
      </div>
      {share.visibility !== 'private' && <CopyLinkButton url={share.share_url} />}
    </>
  )
}
