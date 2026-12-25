import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { keepRemoteClasses, REMOTE_HTML_CLASSES } from './remote-html.ts'

describe('keepRemoteClasses', () => {
  it('keeps every listed class, in the order written', () => {
    assert.equal(keepRemoteClasses(REMOTE_HTML_CLASSES.join(' ')), REMOTE_HTML_CLASSES.join(' '))
    assert.equal(keepRemoteClasses('u-url mention'), 'u-url mention')
  })

  it('drops the rest and joins on single spaces', () => {
    assert.equal(
      keepRemoteClasses('  modal-overlay\tmention\n share-dialog-backdrop  hashtag '),
      'mention hashtag',
    )
  })

  it('matches exact names only', () => {
    assert.equal(keepRemoteClasses('Mention mention-x xmention constructor'), '')
  })

  it('is empty when nothing is left', () => {
    assert.equal(keepRemoteClasses(''), '')
    assert.equal(keepRemoteClasses('modal-overlay'), '')
  })
})
