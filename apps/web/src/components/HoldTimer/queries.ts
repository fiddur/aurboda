import { defaultStrengthHoldTimer, type Timer } from '@aurboda/api-spec'
import { type QueryClient, useQuery } from '@tanstack/react-query'

import { fetchExerciseTimers, fetchUserSettings } from '../../state/api'
import { auth } from '../../state/auth'
import { exerciseTimerOf } from './holdModel'

const FIVE_MIN = 5 * 60 * 1000

export const EXERCISE_TIMERS_KEY = ['exercise-timers'] as const

export const invalidateExerciseTimers = (queryClient: QueryClient): Promise<void> =>
  queryClient.invalidateQueries({ queryKey: [...EXERCISE_TIMERS_KEY] })

export const useExerciseTimers = () =>
  useQuery({
    enabled: Boolean(auth.value.token),
    queryFn: fetchExerciseTimers,
    queryKey: [...EXERCISE_TIMERS_KEY],
    staleTime: FIVE_MIN,
  })

/** The default hold timer of the strength settings, the built-in one until they load. */
export const useDefaultHoldTimer = (): Timer => {
  const { data } = useQuery({
    enabled: Boolean(auth.value.token),
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
    staleTime: FIVE_MIN,
  })
  return data?.strength_hold_timer ?? defaultStrengthHoldTimer
}

/** The exercise's own hold timer (undefined when it uses the default) and the timer a hold of it plays. */
export const useHoldTimer = (exercise: string): { own: Timer | undefined; timer: Timer } => {
  const fallback = useDefaultHoldTimer()
  const own = exerciseTimerOf(useExerciseTimers().data, exercise)
  return { own, timer: own ?? fallback }
}
