/**
 * PublicResource - resolves `/u/:username/:slug` to a shared dashboard, a
 * challenge or a shared exercise and renders the appropriate view. Rendered without app chrome for
 * anonymous visitors; logged-in viewers keep their nav (see AppShell).
 *
 * - Dashboard, owner viewing their own: live, editable dashboard (own controls),
 *   saved via `updateSharedDashboard`.
 * - Dashboard, anyone else: read-only from server-resolved `widget_data`.
 * - Challenge: the race-chart + leaderboard view.
 * - Exercise: one exercise's records, trend and history, the same for everyone.
 */
import type {
  DashboardConfig,
  PublicSharedDashboardResponse,
  SectionType,
  SharedDashboard,
  WidgetDataMap,
} from '@aurboda/api-spec'

import { periodLabel } from '@aurboda/api-spec'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRoute } from 'preact-iso'
import { useEffect, useState } from 'preact/hooks'

import { AttributionLink } from '../../components/AttributionLink'
import { DashboardShareControl } from '../../components/DashboardShareControl'
import { DashboardStarterStrip } from '../../components/DashboardStarterStrip'
import { EditableDashboard } from '../../components/EditableDashboard'
import { clearEditParam, readEditParam } from '../../components/editParam'
import { readPeriodParam, writePeriodParam } from '../../components/periodParam'
import { PeriodDashboardBar, PeriodSwitcher } from '../../components/PeriodSwitcher'
import { PublicMissing } from '../../components/PublicMissing'
import { CopyLinkButton, NativeShareButton } from '../../components/ShareControls'
import { ShareDashboardPeriodDialog } from '../../components/ShareDashboardPeriodDialog'
import { useDashboardDraft } from '../../components/useDashboardDraft'
import { refetchBoardData, usePeriodDashboard } from '../../components/usePeriodDashboard'
import { useScrollRestore } from '../../components/useScrollRestore'
import { PublicWidgetRenderer } from '../../components/widgets'
import {
  fetchPublicResource,
  fetchSharedDashboardData,
  listSharedDashboards,
  updateSharedDashboard,
} from '../../state/api'
import { auth } from '../../state/auth'
import { useHeldPage } from '../../state/page-hold'
import { patchCachedSharedDashboard } from '../../state/sharedDashboardsCache'
import { isNotFound, retryUnlessNotFound } from '../../utils/is-not-found'
import { usePageTitle } from '../../utils/pageTitle'
import { PublicChallenge } from '../Challenges/PublicChallenge'
import { PublicExercise } from '../PublicExercise'
import '../Dashboard/style.css'
import './style.css'

const gridClass = (type: SectionType): string =>
  type === 'links' ? 'links-grid' : type === 'charts' ? 'charts-grid' : 'metrics-grid'

function OwnerSharedDashboard({ username, slug }: { username: string; slug: string }) {
  const queryClient = useQueryClient()
  const [isEditing, setIsEditing] = useState(readEditParam)
  useHeldPage(isEditing)
  useEffect(clearEditParam, [])

  const listQuery = useQuery({
    queryFn: listSharedDashboards,
    queryKey: ['sharedDashboards'],
    refetchOnWindowFocus: false,
    staleTime: 60 * 1000,
  })

  const share = listQuery.data?.find((d) => d.slug === slug)
  usePageTitle(share?.name)

  const draft = useDashboardDraft(
    share?.id ?? '',
    (id, config, options) => updateSharedDashboard(id, { config }, options),
    {
      onError: () => {
        void queryClient.invalidateQueries({ queryKey: ['sharedDashboards'] })
        alert('Failed to save the dashboard. Please try again.')
      },
      onSaved: async (_id, updated) => {
        await patchCachedSharedDashboard(queryClient, updated.id, {
          config: updated.config,
          updated_at: updated.updated_at,
        })
        void refetchBoardData(queryClient, updated.id)
      },
    },
  )

  if (listQuery.isLoading) {
    return (
      <div class="public-dashboard">
        <div class="public-loading">Loading…</div>
      </div>
    )
  }

  if (!share) {
    return (
      <div class="public-dashboard">
        <PublicMissing
          query={listQuery}
          what="Dashboard"
          reason="This shared dashboard does not exist or is no longer available."
        />
      </div>
    )
  }

  return (
    <div class="dashboard public-dashboard owner-dashboard">
      <div class="dashboard-header">
        <h1>{share.name}</h1>
        <div class="dashboard-actions">
          <AttributionLink username={username} />
          <DashboardShareControl share={share} username={username} />
          {isEditing ? (
            <button class="btn-primary" onClick={() => setIsEditing(false)}>
              Done Editing
            </button>
          ) : (
            <button class="btn-edit" onClick={() => setIsEditing(true)} title="Edit dashboard">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" />
                <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" />
              </svg>
            </button>
          )}
        </div>
      </div>

      <OwnerSharedDashboardBody
        share={share}
        config={draft.config ?? share.config}
        isSaving={draft.config !== null}
        isEditing={isEditing}
        onChange={draft.submit}
      />
    </div>
  )
}

function OwnerSharedDashboardBody({
  share,
  config,
  isSaving,
  isEditing,
  onChange,
}: {
  share: SharedDashboard
  config: DashboardConfig
  isSaving: boolean
  isEditing: boolean
  onChange: (next: DashboardConfig) => void
}) {
  const period = usePeriodDashboard(share.id, config, (key) => fetchSharedDashboardData(share.id, key))
  const [sharingPeriod, setSharingPeriod] = useState<string | null>(null)
  const [startsBlank, setStartsBlank] = useState(false)
  useScrollRestore(share.id, period?.period)
  return (
    <>
      {period && <PeriodDashboardBar state={period} onShare={setSharingPeriod} />}
      {sharingPeriod !== null && (
        <ShareDashboardPeriodDialog
          dashboardId={share.id}
          name={share.name}
          period={sharingPeriod}
          publishedUrl={share.visibility === 'private' ? undefined : share.share_url}
          onClose={() => setSharingPeriod(null)}
        />
      )}
      {isEditing && !startsBlank && config.sections.length === 0 && (
        <DashboardStarterStrip
          onBlank={() => setStartsBlank(true)}
          onStart={(starter) =>
            onChange(config.description ? { ...starter, description: config.description } : starter)
          }
        />
      )}
      <EditableDashboard
        config={config}
        isEditing={isEditing}
        boardId={share.id}
        onChange={onChange}
        widgetData={period?.widgetData}
        widgetDataLoading={period ? period.isFetching || isSaving : undefined}
        periodLabel={period?.periodLabel}
        hideWaiting={Boolean(config.period)}
      />
    </>
  )
}

/** A browsable period dashboard's steps: from `earliest` up to the latest finished period. */
interface PeriodBrowsing {
  earliest: string | undefined
  latest: string
  isError: boolean
  select: (key: string) => void
}

function ReadOnlyDashboard({
  username,
  name,
  config,
  widgetData,
  period,
  browsing,
}: {
  username: string
  name: string
  config: DashboardConfig
  widgetData: WidgetDataMap | undefined
  period: string | null | undefined
  browsing: PeriodBrowsing | null
}) {
  const shownPeriod = period ? periodLabel(period) : undefined
  usePageTitle(name)
  return (
    <div class="dashboard public-dashboard">
      <div class="dashboard-header">
        <h1>{name}</h1>
        <div class="dashboard-actions">
          <AttributionLink username={username} />
          <CopyLinkButton url={window.location.href} />
          <NativeShareButton url={window.location.href} title={`${name} — Aurboda`} />
        </div>
      </div>

      {period && browsing ? (
        <PeriodSwitcher
          value={period}
          latest={browsing.latest}
          earliest={browsing.earliest}
          onChange={browsing.select}
        />
      ) : shownPeriod ? (
        <p class="dashboard-period-label">{shownPeriod}</p>
      ) : null}
      {browsing?.isError ? <div class="error">Could not load this period.</div> : null}

      {config.description ? <p class="dashboard-intro">{config.description}</p> : null}

      <div class="sections-grid">
        {config.sections.map((section) => (
          <section key={section.id} class="metrics-section">
            <div class="section-header">
              <h2>{section.title}</h2>
            </div>
            {section.description ? <p class="section-intro">{section.description}</p> : null}
            <div class={gridClass(section.type)}>
              {section.widgets.map((widget) => (
                <PublicWidgetRenderer
                  key={widget.id}
                  widget={widget}
                  data={widgetData?.[widget.id]}
                  periodLabel={shownPeriod}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

/**
 * A dashboard as a visitor sees it: the period the server answered without `period`, and on a browsable
 * period dashboard any other finished period from `period_from` up to that one.
 */
function VisitorDashboard({
  username,
  slug,
  data,
  config,
}: {
  username: string
  slug: string
  data: PublicSharedDashboardResponse
  config: DashboardConfig
}) {
  const latest = data.period_lock === 'browsable' ? data.period : null
  const [selectedPeriod, setSelectedPeriod] = useState<string | null>(() => {
    const fromUrl = readPeriodParam()
    return fromUrl === latest ? null : fromUrl
  })

  const periodQuery = useQuery({
    enabled: Boolean(latest) && selectedPeriod !== null,
    placeholderData: keepPreviousData,
    queryFn: () => fetchPublicResource(username, slug, selectedPeriod ?? undefined),
    queryKey: ['publicResource', username, slug, selectedPeriod],
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: Infinity,
  })

  const browsing: PeriodBrowsing | null = latest
    ? {
        earliest: data.period_from,
        isError: periodQuery.isError,
        latest,
        select: (key) => {
          const next = key === latest ? null : key
          setSelectedPeriod(next)
          writePeriodParam(next)
        },
      }
    : null
  const answered = periodQuery.data
  const shown = browsing && selectedPeriod !== null && answered && 'config' in answered ? answered : data
  useScrollRestore(`${username}/${slug}`, shown.period)

  return (
    <ReadOnlyDashboard
      username={username}
      name={data.name ?? 'Dashboard'}
      config={config}
      widgetData={shown.widget_data}
      period={shown.period}
      browsing={browsing}
    />
  )
}

/**
 * Refetch on focus only what can change while open: not a finished period, and not a failed fetch
 * (an owner's private dashboard 404s here), whose refetch flips the query back to loading and
 * remounts the owner's board, scrolling it to the top.
 */
const refetchWhileOpen = ({
  state,
}: {
  state: { data?: Awaited<ReturnType<typeof fetchPublicResource>> }
}): boolean => state.data !== undefined && !('config' in state.data && state.data.period)

/**
 * A challenge, or an exercise (whose owner edits it on the private exercise page), renders the same for
 * everyone from the public fetch.
 */
const sameForEveryoneView = (
  data: Awaited<ReturnType<typeof fetchPublicResource>>,
  username: string,
  slug: string,
  isOwner: boolean,
) => {
  if (data.type === 'challenge' && data.challenge) {
    return <PublicChallenge username={username} slug={slug} challenge={data.challenge} />
  }
  if (data.type === 'exercise' && data.data) {
    return <PublicExercise username={username} resource={data} data={data.data} isOwner={isOwner} />
  }
  return null
}

export function PublicResource() {
  const { params } = useRoute()
  const username = params.username
  const slug = params.slug
  const isOwner = Boolean(auth.value.token) && auth.value.user === username

  const query = useQuery({
    queryFn: () => fetchPublicResource(username, slug),
    queryKey: ['publicResource', username, slug],
    refetchOnReconnect: refetchWhileOpen,
    refetchOnWindowFocus: refetchWhileOpen,
    retry: retryUnlessNotFound,
    staleTime: 60 * 1000,
  })

  if (query.isLoading) {
    return (
      <div class="public-dashboard">
        <div class="public-loading">Loading…</div>
      </div>
    )
  }

  const data = query.data
  const sameForEveryone = data?.success ? sameForEveryoneView(data, username, slug, isOwner) : null
  if (sameForEveryone) return sameForEveryone

  // Owner of this profile → their live, editable dashboard, independent of the
  // (unauthenticated) public fetch — so a transient failure of that
  // fetch doesn't strip the owner of their editable view.
  if (isOwner) return <OwnerSharedDashboard key={slug} username={username} slug={slug} />

  if (!data?.success || isNotFound(query.error)) return <NotFound query={query} />

  // Non-owner dashboard. `'config' in data` narrows the union (no cast).
  if ('config' in data && data.config) {
    return <VisitorDashboard username={username} slug={slug} data={data} config={data.config} />
  }
  return <NotFound />
}

function NotFound({ query }: { query?: { error: unknown; isPending: boolean } }) {
  return (
    <div class="public-dashboard">
      <PublicMissing query={query} what="Page" reason="This page does not exist or is no longer available." />
    </div>
  )
}
