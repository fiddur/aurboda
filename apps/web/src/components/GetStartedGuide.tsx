import type { OnboardingStepId } from '@aurboda/api-spec'

import { useQuery } from '@tanstack/react-query'
import { subDays } from 'date-fns'
import { useState } from 'preact/hooks'

import { recentTypesParams } from '../pages/AddData/recentTypes'
import {
  fetchActivityTypeDefinitions,
  fetchArchiveImports,
  fetchDataSourcesOverview,
  fetchFollowing,
  fetchMeals,
  fetchNextcloudFilesFolder,
  fetchRecentActivities,
  fetchUserSettings,
  listMyChallengeParticipations,
} from '../state/api'
import { ActivityWatchInstall } from './ActivityWatchInstall'
import { FocusPicker, type FocusTailoring, useFocusTailoring } from './FocusPicker'
import {
  countDone,
  type GetStartedInput,
  type GetStartedStep,
  getStartedSteps,
  isGetStartedVisible,
  showsSocialStep,
  WEARABLE_SOURCES,
} from './get-started-steps'
import { useSaveMenuSettings } from './useMenuSettings'
import './GetStartedGuide.css'

const SIGNAL_STALE_MS = 10 * 60 * 1000
const MANUAL_LOG_DAYS = 30

type DataSignals = Pick<
  GetStartedInput,
  | 'challengeCount'
  | 'followingCount'
  | 'hasDesktopScreenTime'
  | 'hasHealthConnectData'
  | 'hasManualLog'
  | 'wearableConnected'
>

interface Signal<T> {
  settled: boolean
  value: T
}

type SourceSignals = Pick<DataSignals, 'hasDesktopScreenTime' | 'hasHealthConnectData' | 'wearableConnected'>

/** What the overview does not say of a source, a chosen Nextcloud folder or an import, is asked only while no wearable is there. */
const useSourceSignals = (active: boolean): Signal<SourceSignals> => {
  const overview = useQuery({
    enabled: active,
    queryFn: fetchDataSourcesOverview,
    queryKey: ['dataSourcesOverview'],
    staleTime: SIGNAL_STALE_MS,
  })
  const activeSources = (overview.data?.sources ?? []).filter((s) => s.status === 'active').map((s) => s.id)
  const connected = WEARABLE_SOURCES.some((id) => activeSources.includes(id))
  const asksMore = active && !overview.isPending && !connected
  const asksNextcloud = asksMore && activeSources.includes('nextcloud')
  const folder = useQuery({
    enabled: asksNextcloud,
    queryFn: fetchNextcloudFilesFolder,
    queryKey: ['nextcloudFilesFolder'],
    staleTime: SIGNAL_STALE_MS,
  })
  const imports = useQuery({
    enabled: asksMore,
    queryFn: () => fetchArchiveImports(),
    queryKey: ['getStarted', 'archiveImports'],
    staleTime: SIGNAL_STALE_MS,
  })
  return {
    settled:
      !overview.isPending && (!asksNextcloud || !folder.isPending) && (!asksMore || !imports.isPending),
    value: {
      hasDesktopScreenTime: activeSources.includes('activitywatch_desktop'),
      hasHealthConnectData: activeSources.includes('android_app'),
      wearableConnected:
        connected || !!folder.data?.folder_path || !!imports.data?.some((run) => run.status === 'completed'),
    },
  }
}

/** Read again on every visit, and under the keys that logging invalidates: the step is ticked on the way back from it. */
const useManualLogSignal = (active: boolean): Signal<boolean> => {
  const typeDefs = useQuery({
    enabled: active,
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: SIGNAL_STALE_MS,
  })
  const activities = useQuery({
    enabled: active && !typeDefs.isPending,
    queryFn: () =>
      fetchRecentActivities({
        ...recentTypesParams(typeDefs.data ?? []),
        limit: 1,
        lookback_days: MANUAL_LOG_DAYS,
      }),
    queryKey: ['recent-activities', 'get-started'],
    refetchOnMount: 'always',
  })
  const hasActivity = (activities.data?.activities.length ?? 0) > 0
  const asksMeals = active && !activities.isPending && !hasActivity
  const meals = useQuery({
    enabled: asksMeals,
    queryFn: () => fetchMeals({ start: subDays(new Date(), MANUAL_LOG_DAYS).toISOString() }),
    queryKey: ['meals', 'get-started'],
    refetchOnMount: 'always',
  })
  return {
    settled: !activities.isPending && (!asksMeals || !meals.isPending),
    value: hasActivity || !!meals.data?.meals.some((meal) => meal.source === 'manual'),
  }
}

const useSocialSignal = (active: boolean): Signal<{ followingCount: number; challengeCount: number }> => {
  const followingQuery = useQuery({
    enabled: active,
    queryFn: fetchFollowing,
    queryKey: ['following'],
    staleTime: SIGNAL_STALE_MS,
  })
  const followingCount = followingQuery.data?.length ?? 0
  const participationsQuery = useQuery({
    enabled: active && !followingQuery.isPending && followingCount === 0,
    queryFn: listMyChallengeParticipations,
    queryKey: ['challengeParticipations'],
    staleTime: SIGNAL_STALE_MS,
  })
  return {
    settled: !followingQuery.isPending && (followingCount > 0 || !participationsQuery.isPending),
    value: { challengeCount: participationsQuery.data?.length ?? 0, followingCount },
  }
}

/** Calls are made only while `active` and for the steps that show; settled once every one that will run is. */
const useDataSignals = (
  active: boolean,
  hidden: readonly string[],
): Signal<Omit<DataSignals, 'hasManualLog'>> => {
  const asksSocial = active && showsSocialStep(hidden)
  const sources = useSourceSignals(active)
  const social = useSocialSignal(asksSocial)
  return {
    settled: active && sources.settled && (!asksSocial || social.settled),
    value: { ...social.value, ...sources.value },
  }
}

function StepDescription({ step }: { step: GetStartedStep }) {
  if (step.id !== 'computer_time') return <>{step.description}</>
  return (
    <>
      Install{' '}
      <a href="https://activitywatch.net/" target="_blank" rel="noopener noreferrer">
        ActivityWatch
      </a>
      , then paste this into a terminal. It sends app usage here every 5 minutes.
    </>
  )
}

function StepRow({
  step,
  focus,
  onMarkDone,
}: {
  step: GetStartedStep
  focus: FocusTailoring
  onMarkDone: (id: OnboardingStepId) => void
}) {
  const { id } = step
  return (
    <li class={`get-started-step${step.done ? ' done' : ''}`}>
      <span class="get-started-status" role="img" aria-label={step.done ? 'Done' : 'Not done yet'}>
        {step.done && (
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="3">
            <path d="M5 12l5 5 9-10" />
          </svg>
        )}
      </span>
      <div class="get-started-body">
        <span class="get-started-title">{step.title}</span>
        {step.description && (
          <span class="get-started-description">
            <StepDescription step={step} />
          </span>
        )}
        {step.id === 'focus' && !step.done && <FocusPicker focus={focus} loaded />}
        {step.id === 'computer_time' && !step.done && (
          <div class="get-started-inline">
            <ActivityWatchInstall manualHref="/data-sources/activitywatch-desktop" />
          </div>
        )}
      </div>
      <div class="get-started-actions">
        {step.action && (
          <a class="get-started-action" href={step.action.href}>
            {step.action.label}
          </a>
        )}
        {step.manual && id !== 'first_log' && !step.done && (
          <button type="button" class="get-started-mark" onClick={() => onMarkDone(id)}>
            Mark as done
          </button>
        )}
      </div>
    </li>
  )
}

/** The "Get started" checklist at the top of the dashboard; its signals load only until it is hidden. */
export function GetStartedGuide() {
  const [hiddenNow, setHiddenNow] = useState(false)
  const save = useSaveMenuSettings()

  const { data: settings } = useQuery({
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
    staleTime: 5 * 60 * 1000,
  })
  const hidden = settings?.hidden_pages ?? []
  const pinned = settings?.pinned_pages ?? []
  const manualDone = settings?.onboarding_manual_done ?? []
  const withDone = (id: OnboardingStepId) => ({
    onboarding_manual_done: [...manualDone.filter((done) => done !== id), id],
  })

  const active = !!settings && !settings.onboarding_dismissed_at && !hiddenNow
  const signals = useDataSignals(active, hidden)
  const focus = useFocusTailoring(
    { hidden, loaded: !!settings, pinned },
    { asking: true, extra: withDone('focus') },
  )

  const known = {
    ...signals.value,
    dismissed: false,
    focusUnsaved: focus.status.status === 'saving' || focus.status.status === 'error',
    hiddenPages: hidden,
    manualDone,
    pinnedPages: pinned,
  }
  // The first log never decides whether the guide shows, so it is looked for only once the guide does.
  const visible = signals.settled && isGetStartedVisible({ ...known, hasManualLog: false })
  const manualLog = useManualLogSignal(visible)
  if (!visible || !manualLog.settled) return null

  const steps = getStartedSteps({ ...known, hasManualLog: manualLog.value })

  const dismiss = () => {
    setHiddenNow(true)
    save({ onboarding_dismissed_at: new Date().toISOString() })
  }

  return (
    <section class="get-started" aria-labelledby="get-started-title">
      <header class="get-started-header">
        <h2 id="get-started-title">Get started</h2>
        <span class="get-started-count">
          {countDone(steps)} of {steps.length} done
        </span>
      </header>

      <ol class="get-started-steps">
        {steps.map((step) => (
          <StepRow key={step.id} step={step} focus={focus} onMarkDone={(id) => save(withDone(id))} />
        ))}
      </ol>

      <button type="button" class="get-started-hide" onClick={dismiss}>
        Hide this guide
      </button>
    </section>
  )
}
