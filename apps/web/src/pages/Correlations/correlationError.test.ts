import { describe, expect, test } from 'vitest'

import { correlationErrorText } from './correlationError'

const ID_A = '11111111-1111-4111-8111-111111111111'
const ID_B = '22222222-2222-4222-8222-222222222222'

const answered = (data: unknown) => ({ isAxiosError: true, response: { data, status: 400 } })

const unknownPeople = (ids: string[]) =>
  answered({
    error: `Unknown people: ${ids.join(', ')}`,
    error_code: 'unknown_people',
    success: false,
    unknown_ids: ids,
  })

describe('correlationErrorText', () => {
  test('reads an unknown person by the code, not by the id', () => {
    expect(correlationErrorText(unknownPeople([ID_A]), `Unknown people: ${ID_A}`)).toBe(
      'This analysis uses a person no longer listed.',
    )
  })

  test('counts several unknown people', () => {
    expect(correlationErrorText(unknownPeople([ID_A, ID_B]), 'Unknown people')).toBe(
      'This analysis uses 2 people no longer listed.',
    )
  })

  test('keeps the message of any other error, whatever it says', () => {
    expect(
      correlationErrorText(
        answered({ error: `Unknown people: ${ID_A}`, success: false }),
        'As the API put it',
      ),
    ).toBe('As the API put it')
    expect(correlationErrorText(new Error('offline'), 'Analysis failed. Check the inputs and retry.')).toBe(
      'Analysis failed. Check the inputs and retry.',
    )
  })
})
