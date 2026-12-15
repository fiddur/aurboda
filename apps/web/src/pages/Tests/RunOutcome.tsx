export type RunStage = 'ready' | 'running' | 'saving' | 'result' | 'error'

interface Props {
  stage: RunStage
  resultLine: string | null
  metricErrors?: string[] | undefined
  error: string | null
  onDone: () => void
  onRetry: () => void
  onDiscard: () => void
}

export function RunOutcome({ stage, resultLine, metricErrors, error, onDone, onRetry, onDiscard }: Props) {
  if (stage === 'saving') return <p class="test-run-message">Saving…</p>
  if (stage === 'result' && resultLine !== null) {
    return (
      <div class="test-run-message test-run-result">
        <p>
          <strong>{resultLine}</strong>
        </p>
        {metricErrors && metricErrors.length > 0 && (
          <small class="test-run-errors">Not logged: {metricErrors.join('; ')}</small>
        )}
        <button type="button" class="btn-primary" onClick={onDone}>
          Done
        </button>
      </div>
    )
  }
  if (stage === 'error') {
    return (
      <div class="test-run-message test-run-result">
        <p role="alert">{error}</p>
        <div class="test-run-actions">
          <button type="button" class="btn-primary" onClick={onRetry}>
            Try again
          </button>
          <button type="button" class="btn-secondary" onClick={onDiscard}>
            Discard
          </button>
        </div>
      </div>
    )
  }
  return null
}
