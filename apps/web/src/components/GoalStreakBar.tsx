import { goalStreak } from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'

import { fetchGoalHistory, type GoalProgress } from '../state/api'
import { GoalProgressBar } from './GoalProgressBar'

interface GoalStreakBarProps {
  goal: GoalProgress
  completedDays?: number
  showWindow?: boolean
  compact?: boolean
}

export const goalBestQuery = (goalId: string) => ({
  queryFn: () => fetchGoalHistory(goalId, { bucket: 'month', lookback_days: 730 }),
  queryKey: ['goalBest', goalId],
  staleTime: 60 * 60_000,
})

export function GoalStreakBar({ goal, completedDays, showWindow, compact }: GoalStreakBarProps) {
  const streak = completedDays === undefined ? undefined : goalStreak(goal, completedDays)
  const { data } = useQuery({ ...goalBestQuery(goal.id), enabled: !!streak && !compact })

  return (
    <GoalProgressBar
      goal={goal}
      showWindow={showWindow}
      compact={compact}
      streak={streak}
      best={data?.summary.longest_streak?.days}
    />
  )
}
