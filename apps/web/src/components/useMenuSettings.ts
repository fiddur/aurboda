import type { UserSettingsResponse } from '@aurboda/api-spec'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { fetchUserSettings, updateUserSettings } from '../state/api'
import { auth } from '../state/auth'

const SETTINGS_KEY = ['userSettings'] as const
const NO_PAGES: readonly string[] = []

export interface MenuSettings {
  hidden: readonly string[]
  pinned: readonly string[]
  /** No answer yet, neither the settings nor an error. */
  loading: boolean
  /** The lists are the stored ones: a change may build on them. */
  loaded: boolean
}

export type MenuSettingsPatch = { hidden_pages: string[] } | { pinned_pages: string[] }

/**
 * The user's hidden and pinned menu paths; empty while the settings load or when they fail, so the
 * full menu shows.
 */
export const useMenuSettings = (): MenuSettings => {
  const { data, isPending } = useQuery({
    enabled: !!auth.value.token,
    queryFn: fetchUserSettings,
    queryKey: SETTINGS_KEY,
    staleTime: 5 * 60 * 1000,
  })
  return {
    hidden: data?.hidden_pages ?? NO_PAGES,
    loaded: data !== undefined,
    loading: isPending,
    pinned: data?.pinned_pages ?? NO_PAGES,
  }
}

/**
 * Saves one whole list, showing it at once. The cache is updated before the save is queued,
 * not in `onMutate`, because scoped saves run one at a time and a toggle made while one is queued
 * must build on the list it will send. The shared scope keeps them in order: each sends a full list,
 * and an older list arriving last would undo the newer one.
 */
export const useSaveMenuSettings = (
  handlers: { onError?: (err: unknown) => void; onSaved?: () => void } = {},
) => {
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: (patch: MenuSettingsPatch) => updateUserSettings(patch),
    onError: (err) => {
      handlers.onError?.(err)
      void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY })
    },
    onSuccess: () => handlers.onSaved?.(),
    scope: { id: 'menu-settings' },
  })
  return (patch: MenuSettingsPatch) => {
    queryClient.setQueryData<UserSettingsResponse>(SETTINGS_KEY, (current) =>
      current ? { ...current, ...patch } : current,
    )
    mutation.mutate(patch)
  }
}
