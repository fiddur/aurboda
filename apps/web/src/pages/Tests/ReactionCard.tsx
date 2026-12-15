import type { ReactionInput, TestRun } from '@aurboda/api-spec'

import { useState } from 'preact/hooks'

import { UndoBar } from '../../components/UndoBar'
import { useMediaQuery } from '../../components/useMediaQuery'
import { useDeleteTestRun, useRestoreTestRun, useTestRuns } from './queries'
import { ReactionRun } from './ReactionRun'
import { defaultReactionInput, reactionInputLabel, reactionRunRow } from './testRunView'

function RunRow({ run, now, onDelete }: { run: TestRun; now: Date; onDelete: () => void }) {
  const row = reactionRunRow(run, now)
  return (
    <li class="tests-run-row">
      <div class="tests-run-main">
        <span class="tests-run-when">
          {row.when} · {row.input}
        </span>
        <strong class="tests-run-median">{row.median}</strong>
        <span class="tests-muted">
          {row.lapses} · {row.false_starts}
        </span>
        <span class="tests-muted tests-run-device">{row.device}</span>
      </div>
      <button type="button" class="btn-secondary" onClick={onDelete}>
        Delete
      </button>
    </li>
  )
}

function RecentlyDeleted({ now }: { now: Date }) {
  const deleted = useTestRuns('reaction-v1', { deleted: true })
  const restore = useRestoreTestRun()
  const runs = deleted.data ?? []
  if (runs.length === 0) return null
  return (
    <details class="tests-deleted">
      <summary>Recently deleted ({runs.length})</summary>
      <p class="tests-muted">Deleted runs and their metrics can be restored for 30 days.</p>
      {restore.error && (
        <p class="tests-error" role="alert">
          {restore.error.message}
        </p>
      )}
      <ul class="tests-runs">
        {runs.map((run) => {
          const row = reactionRunRow(run, now)
          return (
            <li key={run.id} class="tests-run-row">
              <span>
                {row.when} · {row.input} · <strong>{row.median}</strong>
              </span>
              <button
                type="button"
                class="btn-secondary"
                disabled={restore.isPending}
                onClick={() => restore.mutate(run.id)}
              >
                Restore
              </button>
            </li>
          )
        })}
      </ul>
    </details>
  )
}

export function ReactionCard() {
  const coarse = useMediaQuery('(any-pointer: coarse)')
  const [chosen, setChosen] = useState<ReactionInput | null>(null)
  const [running, setRunning] = useState<ReactionInput | null>(null)
  const [undoId, setUndoId] = useState<string | null>(null)
  const runs = useTestRuns('reaction-v1')
  const remove = useDeleteTestRun()
  const restore = useRestoreTestRun()
  const input = chosen ?? defaultReactionInput(coarse)
  const now = new Date()

  const deleteRun = async (id: string) => {
    setUndoId(null)
    try {
      await remove.mutateAsync(id)
      setUndoId(id)
    } catch {
      // remove.error shows it
    }
  }

  return (
    <section class="tests-card">
      <h2>Reaction time</h2>
      <p>
        Three minutes. A circle appears after a wait of 1 to 4 seconds: respond as soon as you see it.
        Responding before it appears is a false start, and slower than 500 ms is a lapse. Keyboard and touch
        runs are kept apart, since they are not comparable.
      </p>
      <fieldset class="tests-input">
        <legend>Respond with</legend>
        {(['keyboard', 'touch'] as const).map((option) => (
          <label key={option}>
            <input
              type="radio"
              name="reaction-input"
              value={option}
              checked={input === option}
              onChange={() => setChosen(option)}
            />{' '}
            {option === 'keyboard' ? 'Keyboard (space bar)' : reactionInputLabel(option)}
          </label>
        ))}
      </fieldset>
      <button type="button" class="btn-primary" onClick={() => setRunning(input)}>
        Start
      </button>

      {undoId && (
        <UndoBar
          message="Run deleted"
          onUndo={() => restore.mutateAsync(undoId)}
          onClose={() => setUndoId(null)}
        />
      )}
      {(runs.error ?? remove.error) && (
        <p class="tests-error" role="alert">
          {(runs.error ?? remove.error)?.message}
        </p>
      )}
      {runs.data && runs.data.length > 0 && (
        <>
          <h3>Recent runs</h3>
          <ul class="tests-runs">
            {runs.data.map((run) => (
              <RunRow key={run.id} run={run} now={now} onDelete={() => void deleteRun(run.id)} />
            ))}
          </ul>
        </>
      )}
      {runs.data && runs.data.length === 0 && <p class="tests-muted">No runs yet.</p>}
      <RecentlyDeleted now={now} />

      {running && <ReactionRun input={running} onClose={() => setRunning(null)} />}
    </section>
  )
}
