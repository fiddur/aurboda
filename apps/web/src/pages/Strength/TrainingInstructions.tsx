import { TRAINING_INSTRUCTIONS_MAX_LENGTH } from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import axios from 'axios'
import { useState } from 'preact/hooks'

import { fetchTrainingInstructions, saveTrainingInstructions } from '../../state/api'
import { auth } from '../../state/auth'
import { apiErrorText } from '../../utils/profile'
import { instructionsEdit } from './trainingInstructionsModel'

const QUERY_KEY = ['training-instructions']

const saveError = (err: unknown): string =>
  axios.isAxiosError(err)
    ? apiErrorText((err.response?.data as { error?: unknown } | undefined)?.error, err.message)
    : err instanceof Error
      ? err.message
      : 'The training instructions could not be saved.'

const InstructionsText = ({ text }: { text: string }) => (
  <>
    {text ? (
      <p class="strength-instructions-text">{text}</p>
    ) : (
      <p class="strength-muted">
        Write once what anyone planning your training should know: goals, split, equipment at hand, injuries
        to work around. Assistants read it before planning a workout.
      </p>
    )}
    <p class="strength-muted strength-hint">Private: never shared or posted.</p>
  </>
)

const InstructionsForm = ({
  stored,
  draft,
  saving,
  error,
  onInput,
  onSave,
  onCancel,
}: {
  stored: string
  draft: string
  saving: boolean
  error: string | undefined
  onInput: (text: string) => void
  onSave: () => void
  onCancel: () => void
}) => {
  const edit = instructionsEdit(stored, draft)
  return (
    <>
      <textarea
        class="strength-instructions-input"
        aria-label="Training instructions"
        rows={8}
        maxLength={TRAINING_INSTRUCTIONS_MAX_LENGTH}
        value={draft}
        placeholder="Goals, split, equipment at hand, injuries to work around"
        onInput={(e) => onInput((e.target as HTMLTextAreaElement).value)}
      />
      {edit.tooLong && <p class="strength-error">At most {TRAINING_INSTRUCTIONS_MAX_LENGTH} characters.</p>}
      {edit.clears && <p class="strength-muted">Saving an empty text removes the instructions.</p>}
      {error && <p class="strength-error">{error}</p>}
      <div class="strength-row-actions">
        <button
          type="button"
          class="btn-primary"
          disabled={!edit.dirty || edit.tooLong || saving}
          onClick={onSave}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button type="button" class="btn-secondary" disabled={saving} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </>
  )
}

export function TrainingInstructions() {
  const queryClient = useQueryClient()
  const query = useQuery({
    enabled: !!auth.value.token,
    queryFn: fetchTrainingInstructions,
    queryKey: QUERY_KEY,
  })
  const [draft, setDraft] = useState<string | undefined>()
  const save = useMutation({
    mutationFn: saveTrainingInstructions,
    onSuccess: (result) => {
      queryClient.setQueryData(QUERY_KEY, result)
      setDraft(undefined)
    },
  })

  const stored = query.data?.text ?? ''
  const editing = draft !== undefined

  const startEditing = () => {
    save.reset()
    setDraft(stored)
  }

  return (
    <section class="strength-section">
      <div class="strength-section-heading">
        <h2>Training instructions</h2>
        {!editing && query.data && (
          <button type="button" class="btn-secondary" onClick={startEditing}>
            Edit
          </button>
        )}
      </div>
      <div class="strength-card">
        {query.isError && <p class="strength-error">Your training instructions could not be loaded.</p>}
        {query.isLoading && <p class="strength-muted">Loading…</p>}
        {editing ? (
          <InstructionsForm
            stored={stored}
            draft={draft}
            saving={save.isPending}
            error={save.isError ? saveError(save.error) : undefined}
            onInput={setDraft}
            onSave={() => save.mutate(draft)}
            onCancel={() => setDraft(undefined)}
          />
        ) : (
          query.data && <InstructionsText text={stored} />
        )}
      </div>
    </section>
  )
}
