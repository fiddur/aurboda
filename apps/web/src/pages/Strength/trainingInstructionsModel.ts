import { TRAINING_INSTRUCTIONS_MAX_LENGTH } from '@aurboda/api-spec'

export interface InstructionsEdit {
  /** The draft differs from what is stored, so Save has something to do. */
  dirty: boolean
  /** The draft is over the length the server accepts. */
  tooLong: boolean
  /** Saving the draft removes the stored text, since a blank text clears it. */
  clears: boolean
}

const isBlank = (text: string): boolean => text.trim() === ''

export const instructionsEdit = (stored: string, draft: string): InstructionsEdit => ({
  clears: !isBlank(stored) && isBlank(draft),
  dirty: isBlank(stored) ? !isBlank(draft) : draft !== stored,
  tooLong: draft.length > TRAINING_INSTRUCTIONS_MAX_LENGTH,
})
