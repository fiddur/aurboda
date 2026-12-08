import { feedPostMessageMaxLength } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import type { Note } from '../db/index.ts'

import { autoshareMessage, groupDescription } from './autoshare-deps.ts'

const note = (id: string, content: string, createdMinute: number, over: Partial<Note> = {}): Note => ({
  content,
  created_at: new Date(Date.UTC(2026, 11, 8, 11, createdMinute)),
  entity_id: 'a',
  entity_type: 'activity',
  id,
  updated_at: new Date(Date.UTC(2026, 11, 8, 11, createdMinute)),
  ...over,
})

describe('groupDescription', () => {
  test('joins the members’ user-typed notes oldest first, each once', () => {
    const shared = note('n2', 'Second', 20)
    const notes = new Map([
      ['a', [shared]],
      ['b', [note('n1', 'First', 10), shared]],
    ])
    expect(groupDescription(notes, ['a', 'b'])).toBe('First\nSecond')
  })

  test('leaves out notes a source wrote, blank notes and members outside the group', () => {
    const notes = new Map([
      ['a', [note('n1', 'Synced', 10, { source: 'oura' }), note('n2', '  ', 11)]],
      ['c', [note('n3', 'Elsewhere', 12)]],
    ])
    expect(groupDescription(notes, ['a', 'b'])).toBeUndefined()
  })
})

describe('autoshareMessage', () => {
  test('puts the description before the rule’s fixed message', () => {
    expect(autoshareMessage('Breaks to check the bread', '#aurboda')).toBe(
      'Breaks to check the bread\n\n#aurboda',
    )
  })

  test('is either part alone, or null with neither', () => {
    expect(autoshareMessage('Only the description', null)).toBe('Only the description')
    expect(autoshareMessage(undefined, ' #aurboda ')).toBe('#aurboda')
    expect(autoshareMessage(undefined, '  ')).toBeNull()
  })

  test('cuts a description too long for a post, keeping the rule’s message whole', () => {
    const message = autoshareMessage('x'.repeat(feedPostMessageMaxLength), '#aurboda')
    expect(message).toHaveLength(feedPostMessageMaxLength)
    expect(message!.endsWith('…\n\n#aurboda')).toBe(true)
  })
})
