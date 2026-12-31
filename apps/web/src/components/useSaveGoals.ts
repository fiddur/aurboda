import type { Goal } from '@aurboda/api-spec'

import { useMutation, useQueryClient } from '@tanstack/react-query'

import { fetchUserSettings, updateUserSettings } from '../state/api'
import { pageRenewal } from '../state/kept'

/**
 * Saves a change to the goals. They are stored as one list, so the change is applied to the list as the
 * server has it, one save at a time: a form with an older list cannot undo what another one saved. With `edits` the
 * change puts in a goal as the page had it, which can be a kept copy older than the server's.
 */
export const useSaveGoals = ({ edits = false } = {}) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (change: (goals: Goal[]) => Goal[]) => {
      const page = pageRenewal.visit()
      const { goals } = await fetchUserSettings()
      return updateUserSettings(
        { goals: change(goals ?? []) },
        edits ? { from_page: () => page } : { replaces_knowingly: true },
      )
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['userSettings'], data)
      void queryClient.invalidateQueries({ queryKey: ['userSettings'] })
      void queryClient.invalidateQueries({ queryKey: ['goalsProgress'] })
    },
    scope: { id: 'goals' },
  })
}
