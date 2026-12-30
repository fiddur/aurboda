import type { DataSourceId, OnboardingStepId } from '@aurboda/api-spec'

import { focusFromHidden } from './menu-focus'
import { isPageHidden } from './nav-links'

/** `first_log` is never stored, so it is no `OnboardingStepId`. */
export type GetStartedStepId = OnboardingStepId | 'first_log'

export interface GetStartedInput {
  dismissed: boolean
  manualDone: readonly OnboardingStepId[]
  hiddenPages: readonly string[]
  pinnedPages: readonly string[]
  /** An answer to the focus question is on its way or failed: the question stays until it is saved. */
  focusUnsaved: boolean
  hasHealthConnectData: boolean
  wearableConnected: boolean
  hasDesktopScreenTime: boolean
  hasManualLog: boolean
  followingCount: number
  challengeCount: number
}

export interface GetStartedStep {
  id: GetStartedStepId
  title: string
  /** Absent where the row carries its own text, or needs none. */
  description?: string
  /** Absent where the row carries its own inline setup (the ActivityWatch installer). */
  action?: { label: string; href: string }
  done: boolean
  /** Aurboda cannot see this step happen, so the user marks it done. */
  manual: boolean
}

/** The sources that settle the wearable step as soon as the overview calls them active. */
export const WEARABLE_SOURCES: readonly DataSourceId[] = [
  'garmin',
  'oura',
  'strava',
  'gravl',
  'withings',
  'wahoo',
  'health_bridge',
  'dropbox',
]

const SHARING_PAGES = ['/feed', '/challenges', '/dashboards']

export const showsComputerStep = (hidden: readonly string[]): boolean =>
  !isPageHidden('/screentime-categories', hidden)

export const showsSocialStep = (hidden: readonly string[]): boolean =>
  SHARING_PAGES.some((page) => !isPageHidden(page, hidden))

/** Only for someone whom no watch and no phone brings data. */
export const showsFirstLogStep = (
  input: Pick<GetStartedInput, 'hasHealthConnectData' | 'wearableConnected'>,
): boolean => !input.wearableConnected && !input.hasHealthConnectData

const tracksOnlyNutrition = (hidden: readonly string[]): boolean => {
  const focus = focusFromHidden(hidden)
  return focus.length === 1 && focus[0] === 'nutrition'
}

const focusStep = (input: GetStartedInput): GetStartedStep => {
  const done =
    !input.focusUnsaved &&
    (input.manualDone.includes('focus') || input.hiddenPages.length > 0 || input.pinnedPages.length > 0)
  return done
    ? {
        action: { href: '/settings#menu', label: 'Change' },
        done,
        id: 'focus',
        manual: false,
        title: 'Your menu is tailored',
      }
    : { done, id: 'focus', manual: false, title: 'What are you tracking?' }
}

const firstLogStep = (input: GetStartedInput): GetStartedStep => ({
  action: { href: tracksOnlyNutrition(input.hiddenPages) ? '/meals' : '/add', label: 'Add' },
  description: 'No watch needed: what you log by hand counts too.',
  done: input.hasManualLog,
  id: 'first_log',
  manual: false,
  title: 'Log your first activity or meal',
})

export const getStartedSteps = (input: GetStartedInput): GetStartedStep[] => [
  focusStep(input),
  {
    action: { href: '/data-sources/android-app', label: 'Get the app' },
    description: 'Steps, sleep, heart rate and workouts from Health Connect.',
    done: input.hasHealthConnectData,
    id: 'android_app',
    manual: false,
    title: 'Install the Android app',
  },
  {
    action: { href: '/data-sources', label: 'Connect' },
    description: 'Garmin, Oura, Withings and more, or import what you already have.',
    done: input.wearableConnected,
    id: 'wearable',
    manual: false,
    title: 'Connect your watch or ring',
  },
  ...(showsFirstLogStep(input) ? [firstLogStep(input)] : []),
  ...(showsComputerStep(input.hiddenPages)
    ? [
        {
          description:
            'Install ActivityWatch, then paste this into a terminal. It sends app usage here every 5 minutes.',
          done: input.hasDesktopScreenTime,
          id: 'computer_time' as const,
          manual: false,
          title: 'Track time at your computer',
        },
      ]
    : []),
  ...(showsSocialStep(input.hiddenPages)
    ? [
        {
          action: { href: '/feed', label: 'Find people' },
          description: 'Your feed shows people you follow.',
          done: input.followingCount > 0 || input.challengeCount > 0,
          id: 'social' as const,
          manual: false,
          title: 'Follow a friend or join a challenge',
        },
      ]
    : []),
  {
    action: { href: '/data-sources/aurboda#ai-assistant', label: 'Show me how' },
    description: "Connect Claude or another AI assistant, then ask 'did I sleep better on days I ran?'",
    done: input.manualDone.includes('ask_ai'),
    id: 'ask_ai',
    manual: true,
    title: 'Ask your data questions',
  },
]

export const countDone = (steps: readonly GetStartedStep[]): number => steps.filter((s) => s.done).length

/** Steps that came after accounts had finished the guide, which must not bring it back for them. */
const ADDED_STEPS: readonly GetStartedStepId[] = ['focus', 'first_log']

export const isGetStartedVisible = (input: GetStartedInput): boolean =>
  !input.dismissed && getStartedSteps(input).some((step) => !step.done && !ADDED_STEPS.includes(step.id))
