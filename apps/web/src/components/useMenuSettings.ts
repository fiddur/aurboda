import { DEFAULT_APP_TABS, type OnboardingStepId, type UserSettingsResponse } from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { PageVisit } from '../state/page-renewal'

import { tellAppMenuChanged } from '../embed'
import { fetchUserSettings, updateUserSettings } from '../state/api'
import { auth } from '../state/auth'
import { pageRenewal } from '../state/kept'

const SETTINGS_KEY = ['userSettings'] as const
const SAVE_KEY = ['menu-settings'] as const
const NO_PAGES: readonly string[] = []

export interface MenuSettings {
  hidden: readonly string[]
  pinned: readonly string[]
  /** The places on the Android app's bottom bar, before More. */
  appTabs: readonly string[]
  /** No answer yet, neither the settings nor an error. */
  loading: boolean
  /** The lists are the stored ones: a change may build on them. */
  loaded: boolean
}

export interface MenuSettingsPatch {
  /** Null goes back to the usual places. */
  app_tabs?: string[] | null
  hidden_pages?: string[]
  pinned_pages?: string[]
  onboarding_manual_done?: OnboardingStepId[]
  onboarding_dismissed_at?: string
}

/**
 * The user's hidden and pinned menu paths, empty while the settings load or when they fail, so the
 * full menu shows; and the app's tabs, the usual ones until then.
 */
export const useMenuSettings = (): MenuSettings => {
  const { data, isPending } = useQuery({
    enabled: !!auth.value.token,
    queryFn: fetchUserSettings,
    queryKey: SETTINGS_KEY,
    staleTime: 5 * 60 * 1000,
  })
  return {
    appTabs: data?.app_tabs ?? DEFAULT_APP_TABS,
    hidden: data?.hidden_pages ?? NO_PAGES,
    loaded: data !== undefined,
    loading: isPending,
    pinned: data?.pinned_pages ?? NO_PAGES,
  }
}

/**
 * Saves one or more whole lists, showing them at once. The cache is updated before the save is queued,
 * not in `onMutate`, because scoped saves run one at a time and a toggle made while one is queued
 * must build on the list it will send. The shared scope keeps them in order: each sends full lists,
 * and an older list arriving last would undo the newer one.
 *
 * A read under way when the change is made is dropped, because its answer may be from before the save.
 * The settings are read again once the last save is through, which also takes back one that failed; the
 * Android app around the page is told then too.
 */
export const useSaveMenuSettings = (
  handlers: { onError?: (err: unknown) => void; onSaved?: () => void } = {},
) => {
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: ({ page, patch }: { page: PageVisit; patch: MenuSettingsPatch }) =>
      updateUserSettings(patch, { from_page: () => page }),
    onError: (err) => handlers.onError?.(err),
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: SAVE_KEY }) > 1) return
      void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY })
      tellAppMenuChanged()
    },
    mutationKey: SAVE_KEY,
    onSuccess: () => handlers.onSaved?.(),
    scope: { id: 'menu-settings' },
  })
  return (patch: MenuSettingsPatch) => {
    const { app_tabs, ...lists } = patch
    const shown = app_tabs === undefined ? lists : { ...lists, app_tabs: app_tabs ?? [...DEFAULT_APP_TABS] }
    void queryClient.cancelQueries({ queryKey: SETTINGS_KEY })
    queryClient.setQueryData<UserSettingsResponse>(SETTINGS_KEY, (current) =>
      current ? { ...current, ...shown } : current,
    )
    mutation.mutate({ page: pageRenewal.visit(), patch })
  }
}
