import type { Goal } from '@aurboda/api-spec'

import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useEffect, useRef, useState } from 'preact/hooks'

import { CreatePanel } from '../../components/CreatePanel'
import { goalsUrl, parseRange } from '../../components/goal-history-range'
import { withGoal } from '../../components/goalEditing'
import { goalFromQuery } from '../../components/goalPrefill'
import { NewGoalForm } from '../../components/NewGoalForm'
import { useSaveGoals } from '../../components/useSaveGoals'
import { fetchUserSettings, requestErrorMessage } from '../../state/api'
import { auth } from '../../state/auth'
import { newId } from '../../utils/uuid'
import { GoalCards } from './GoalCards'
import './style.css'

function GoalsPage() {
  const { query, route } = useLocation()
  const [prefilled, setPrefilled] = useState(() => goalFromQuery(query, query.new ? newId() : ''))
  const [creating, setCreating] = useState(prefilled !== undefined)
  const [reorderOn, setReorderOn] = useState(false)
  const [status, setStatus] = useState('')
  const newGoalButton = useRef<HTMLButtonElement>(null)
  const create = useSaveGoals()

  useEffect(() => {
    if (query.new) route(goalsUrl({ embed: query.embed === '1', range: parseRange(query.range) }), true)
  }, [])

  const { data: userSettings, error } = useQuery({
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })

  const changeOpen = (open: boolean) => {
    if (open) {
      create.reset()
      setStatus('')
      setReorderOn(false)
    } else setPrefilled(undefined)
    setCreating(open)
  }

  const createGoal = (goal: Goal) =>
    create.mutate((goals) => withGoal(goals, goal), {
      onSuccess: () => {
        changeOpen(false)
        setStatus('Goal created')
      },
    })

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
  const canReorder = goals.length > 1
  const reordering = reorderOn && canReorder

  return (
    <>
      <CreatePanel
        title="Goals"
        action="New goal"
        open={creating}
        onOpenChange={changeOpen}
        status={status || (creating ? undefined : saveError)}
        buttonRef={newGoalButton}
        actions={
          canReorder && (
            <button
              type="button"
              class="btn-secondary"
              onClick={() => {
                setStatus('')
                setReorderOn(!reordering)
              }}
            >
              {reordering ? 'Done' : 'Reorder'}
            </button>
          )
        }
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

      <GoalCards goals={goals} reordering={reordering} newGoalButton={newGoalButton} onStatus={setStatus} />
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
