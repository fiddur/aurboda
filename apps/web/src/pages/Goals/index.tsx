import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useEffect, useState } from 'preact/hooks'

import { CreatePanel } from '../../components/CreatePanel'
import { type GoalHistoryRange, goalsUrl, parseRange } from '../../components/goal-history-range'
import { withGoal } from '../../components/goalEditing'
import { goalLabel } from '../../components/goalFormat'
import { GoalHistoryPanel } from '../../components/GoalHistoryPanel'
import { goalFromQuery } from '../../components/goalPrefill'
import { GoalsSettings } from '../../components/GoalsSettings'
import { GoalStreakBar } from '../../components/GoalStreakBar'
import { NewGoalForm } from '../../components/NewGoalForm'
import { useGoalStreaks } from '../../components/useGoalStreaks'
import { useSaveGoals } from '../../components/useSaveGoals'
import { fetchGoalsProgress, fetchUserSettings, type Goal, requestErrorMessage } from '../../state/api'
import { auth } from '../../state/auth'
import { newId } from '../../utils/uuid'
import './style.css'

type WindowedGoal = Exclude<Goal, { goal_type: 'trend' }>

const isWindowed = (goal: Goal): goal is WindowedGoal => goal.goal_type !== 'trend'

function GoalCards({ goals }: { goals: Goal[] }) {
  const { query, route } = useLocation()
  const openGoalId = query.history
  const range = parseRange(query.range)
  const embed = query.embed === '1'

  const changeRange = (r: GoalHistoryRange) => route(goalsUrl({ embed, history: openGoalId, range: r }), true)

  const { data: goalsProgress, isLoading } = useQuery({
    queryFn: fetchGoalsProgress,
    queryKey: ['goalsProgress'],
    refetchInterval: 60000, // Refresh every minute
  })

  const { data: goalStreaks } = useGoalStreaks({ refetchInterval: 5 * 60_000 })

  if (isLoading) return <p class="loading">Loading...</p>

  const progressMap = new Map(goalsProgress?.map((p) => [p.id, p]) ?? [])
  const completedDays = new Map(goalStreaks?.map((s) => [s.id, s.completed_days]) ?? [])

  const windowedGoals = goals.filter(isWindowed)
  const firstWindow = windowedGoals[0]?.window
  const allSameWindow = firstWindow !== undefined && windowedGoals.every((g) => g.window === firstWindow)

  return (
    <>
      <div class="goals-list">
        {goals.map((goal) => {
          const progress = progressMap.get(goal.id)
          if (!progress) {
            // Fallback if progress not yet loaded
            return (
              <div key={goal.id} class="goal-progress loading">
                <div class="goal-header">
                  <span class="goal-label">{goalLabel(goal)}</span>
                </div>
                <div class="progress-container">
                  <div class="progress-bar loading" style={{ width: '0%' }} />
                </div>
              </div>
            )
          }
          const isOpen = goal.id === openGoalId
          return (
            <div key={goal.id}>
              <a
                class="goal-card"
                href={goalsUrl({ embed, history: isOpen ? undefined : goal.id, range })}
                aria-expanded={isOpen}
              >
                <GoalStreakBar
                  goal={progress}
                  completedDays={completedDays.get(goal.id)}
                  showWindow={!allSameWindow}
                />
              </a>
              {isOpen && <GoalHistoryPanel goal={goal} range={range} onRangeChange={changeRange} />}
            </div>
          )
        })}
      </div>

      <p class="goals-footer">
        {allSameWindow ? (
          <>Rolling {firstWindow} window from today.</>
        ) : windowedGoals.length > 0 ? (
          <>Rolling windows from today.</>
        ) : null}
      </p>
    </>
  )
}

function GoalsPage() {
  const { query, route } = useLocation()
  const [prefilled, setPrefilled] = useState(() => goalFromQuery(query, query.new ? newId() : ''))
  const [creating, setCreating] = useState(prefilled !== undefined)
  const create = useSaveGoals()

  useEffect(() => {
    if (query.new) route(goalsUrl({ embed: query.embed === '1', range: parseRange(query.range) }), true)
  }, [])

  const { data: userSettings, error } = useQuery({
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })

  const changeOpen = (open: boolean) => {
    if (open) create.reset()
    else setPrefilled(undefined)
    setCreating(open)
  }

  const createGoal = (goal: Goal) =>
    create.mutate((goals) => withGoal(goals, goal), { onSuccess: () => changeOpen(false) })

  const saveError = create.isError ? requestErrorMessage(create.error, 'Failed to save the goal') : undefined

  if (!userSettings) {
    return (
      <>
        <h1>Goals</h1>
        {error ? (
          <p class="error">{requestErrorMessage(error, 'Could not load your goals')}</p>
        ) : (
          <p class="loading">Loading...</p>
        )}
      </>
    )
  }

  const goals = userSettings.goals ?? []

  return (
    <>
      <CreatePanel
        title="Goals"
        action="New goal"
        open={creating}
        onOpenChange={changeOpen}
        status={creating ? undefined : create.isSuccess ? 'Goal created' : saveError}
      >
        {creating && (
          <NewGoalForm
            initialGoal={prefilled}
            isSaving={create.isPending}
            saveError={saveError}
            onCreate={createGoal}
            onCancel={() => changeOpen(false)}
          />
        )}
      </CreatePanel>

      {goals.length > 0 ? (
        <>
          <GoalCards goals={goals} />
          <GoalsSettings goals={goals} />
        </>
      ) : (
        <p class="no-goals">No goals yet. Set a target for a metric or an activity measure.</p>
      )}
    </>
  )
}

export function Goals() {
  return (
    <div class="page page--full goals-page">
      {auth.value.token ? (
        <GoalsPage />
      ) : (
        <>
          <h1>Goals</h1>
          <p>Please log in to view your goals.</p>
        </>
      )}
    </div>
  )
}
