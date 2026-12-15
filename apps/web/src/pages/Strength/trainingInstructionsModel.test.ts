import { TRAINING_INSTRUCTIONS_MAX_LENGTH } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { instructionsEdit } from './trainingInstructionsModel'

describe('instructionsEdit', () => {
  test('an unchanged draft has nothing to save', () => {
    expect(instructionsEdit('Upper/lower', 'Upper/lower')).toEqual({
      clears: false,
      dirty: false,
      tooLong: false,
    })
  })

  test('a changed draft is dirty', () => {
    expect(instructionsEdit('Upper/lower', 'Upper/lower, four days').dirty).toBe(true)
  })

  test('a first text is dirty and clears nothing', () => {
    expect(instructionsEdit('', 'Full body')).toEqual({ clears: false, dirty: true, tooLong: false })
  })

  test('blanking a stored text clears it', () => {
    expect(instructionsEdit('Full body', '  \n ')).toEqual({ clears: true, dirty: true, tooLong: false })
  })

  test('a blank draft over nothing stored has nothing to save', () => {
    expect(instructionsEdit('', '   ')).toEqual({ clears: false, dirty: false, tooLong: false })
  })

  test('a draft over the limit is too long', () => {
    expect(instructionsEdit('', 'x'.repeat(TRAINING_INSTRUCTIONS_MAX_LENGTH)).tooLong).toBe(false)
    expect(instructionsEdit('', 'x'.repeat(TRAINING_INSTRUCTIONS_MAX_LENGTH + 1)).tooLong).toBe(true)
  })
})
