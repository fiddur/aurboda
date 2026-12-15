import type { TestProtocol } from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { useState } from 'preact/hooks'

import { UndoBar } from '../../components/UndoBar'
import { type TestRunOf, useDeleteTestRun, useRestoreTestRun, useTestRuns } from './queries'

interface Props<P extends TestProtocol> {
  protocol: P
  row: (run: TestRunOf<P>, now: Date) => ComponentChildren
  deletedRow: (run: TestRunOf<P>, now: Date) => ComponentChildren
}

function RecentlyDeleted<P extends TestProtocol>({
  protocol,
  deletedRow,
  now,
}: Pick<Props<P>, 'protocol' | 'deletedRow'> & { now: Date }) {
  const deleted = useTestRuns(protocol, { deleted: true })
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
        {runs.map((run) => (
          <li key={run.id} class="tests-run-row">
            <span>{deletedRow(run, now)}</span>
            <button
              type="button"
              class="btn-secondary"
              disabled={restore.isPending}
              onClick={() => restore.mutate(run.id)}
            >
              Restore
            </button>
          </li>
        ))}
      </ul>
    </details>
  )
}

export function RunHistory<P extends TestProtocol>({ protocol, row, deletedRow }: Props<P>) {
  const [undoId, setUndoId] = useState<string | null>(null)
  const runs = useTestRuns(protocol)
  const remove = useDeleteTestRun()
  const restore = useRestoreTestRun()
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
    <>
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
              <li key={run.id} class="tests-run-row">
                <div class="tests-run-main">{row(run, now)}</div>
                <button type="button" class="btn-secondary" onClick={() => void deleteRun(run.id)}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {runs.data && runs.data.length === 0 && <p class="tests-muted">No runs yet.</p>}
      <RecentlyDeleted protocol={protocol} deletedRow={deletedRow} now={now} />
    </>
  )
}
