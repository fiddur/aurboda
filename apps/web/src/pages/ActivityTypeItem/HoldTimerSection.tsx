import type { ActivityMeasures } from '@aurboda/api-spec'

import { useState } from 'preact/hooks'

import { hasTimedSets, holdTimerSummary } from '../../components/HoldTimer/holdModel'
import { HoldSoundsEditor } from '../../components/HoldTimer/HoldSoundsEditor'
import { useHoldTimer } from '../../components/HoldTimer/queries'
import { SETS_PATH } from '../Strength/constants'

/** The exercise's hold timer, or that it uses the default of the strength settings, with Edit. */
export const HoldTimerSection = ({ exercise }: { exercise: string }) => {
  const { own, timer } = useHoldTimer(exercise)
  const [editing, setEditing] = useState(false)
  return (
    <section class="activity-type-item-section">
      <h2>Hold timer</h2>
      <p>
        {own ? holdTimerSummary(own) : 'Uses your default'}
        {!own && <span class="activity-type-item-caption"> ({holdTimerSummary(timer)})</span>}
      </p>
      <p class="activity-type-item-caption">
        Time it on a timed set plays it: the end sound rings at the goal, which comes from the set.
      </p>
      {editing ? (
        <HoldSoundsEditor exercise={exercise} own={own} timer={timer} onClose={() => setEditing(false)} />
      ) : (
        <button type="button" class="btn-secondary" onClick={() => setEditing(true)}>
          Edit
        </button>
      )}
    </section>
  )
}

/** The Hold timer section, for an exercise of the sets done as timed holds; nothing for any other item. */
export const HoldTimerSectionFor = ({
  field,
  sessions,
  value,
}: {
  field: string
  sessions: readonly { measures?: ActivityMeasures }[]
  value: string
}) =>
  field === SETS_PATH && hasTimedSets(sessions) ? <HoldTimerSection key={value} exercise={value} /> : null
