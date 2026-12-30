import type { Goal } from '@aurboda/api-spec'

import { useEffect, useRef, useState } from 'preact/hooks'

import { orderGoals } from '../../components/goalEditing'
import { goalLabel } from '../../components/goalFormat'
import { createLatestWinsSaver } from '../../components/latestWinsSaver'
import { useSaveGoals } from '../../components/useSaveGoals'
import { requestErrorMessage } from '../../state/api'

/** The goals in the order the user gives them: a move shows at once and is saved as it is made. */
export const useGoalOrder = (goals: Goal[]) => {
  const { mutateAsync } = useSaveGoals()
  // The order given here, until the server's has it. In a ref too, since a second move can come before the
  // first one is rendered.
  const latest = useRef<string[]>()
  const [order, setOrder] = useState<string[]>()
  const [error, setError] = useState<string>()
  const [moved, setMoved] = useState('')

  const show = (ids: string[] | undefined) => {
    latest.current = ids
    setOrder(ids)
  }
  const [saver] = useState(() =>
    createLatestWinsSaver((ids: string[]) => mutateAsync((current) => orderGoals(current, ids)), {
      onError: (cause) => {
        show(undefined)
        setMoved('')
        setError(requestErrorMessage(cause, 'Could not save the order'))
      },
    }),
  )

  // Not as soon as the save is answered: the goals come with their new order a moment later, and the cards
  // would go back to the old one in between.
  useEffect(() => {
    if (!saver.isBusy()) show(undefined)
  }, [goals])

  const inOrder = (ids: string[] | undefined) => (ids ? orderGoals(goals, ids) : goals)

  /** Moves a goal to the place that `to` gives for the place it has. */
  const move = (id: string, to: (index: number, ids: string[]) => number) => {
    const current = inOrder(latest.current)
    const ids = current.map((goal) => goal.id)
    const from = ids.indexOf(id)
    const index = to(from, ids)
    if (from === -1 || index === from || index < 0 || index >= ids.length) return
    const next = ids.toSpliced(from, 1).toSpliced(index, 0, id)
    show(next)
    setError(undefined)
    setMoved(`${goalLabel(current[from])} moved to ${index + 1} of ${ids.length}`)
    saver.submit(next)
  }

  return { error, move, moved, ordered: inOrder(order) }
}
