import type { Goal } from '@aurboda/api-spec'

import { useMutation, useQueryClient } from '@tanstack/react-query'

import { fetchUserSettings, updateUserSettings } from '../state/api'

/**
 * Saves a change to the goals. They are stored as one list, so the change is applied to the list as the
 * server has it, one save at a time: a form with an older list cannot undo what another one saved.
 */
export const useSaveGoals = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (change: (goals: Goal[]) => Goal[]) => {
      const { goals } = await fetchUserSettings()
      return updateUserSettings({ goals: change(goals ?? []) }, { replaces_knowingly: true })
    },
    // It may have failed because the goals have changed since they were loaded.
    onError: () => void queryClient.invalidateQueries({ queryKey: ['userSettings'] }),
    onSuccess: (data) => {
      queryClient.setQueryData(['userSettings'], data)
      void queryClient.invalidateQueries({ queryKey: ['userSettings'] })
      void queryClient.invalidateQueries({ queryKey: ['goalsProgress'] })
    },
    scope: { id: 'goals' },
  })
}
