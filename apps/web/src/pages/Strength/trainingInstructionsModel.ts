import { TRAINING_INSTRUCTIONS_MAX_LENGTH } from '@aurboda/api-spec'

export interface InstructionsEdit {
  dirty: boolean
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
