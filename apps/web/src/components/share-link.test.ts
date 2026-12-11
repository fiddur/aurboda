import { describe, expect, test, vi } from 'vitest'

import { canNativeShare, copyText, isAbortError } from './share-link'

describe('canNativeShare', () => {
  test('is true only when navigator.share is a function', () => {
    expect(canNativeShare({ share: () => Promise.resolve() })).toBe(true)
    expect(canNativeShare({})).toBe(false)
    expect(canNativeShare({ share: 'nope' })).toBe(false)
    expect(canNativeShare(undefined)).toBe(false)
  })
})

describe('copyText', () => {
  test('writes to the clipboard when it can, without a prompt', async () => {
    const writeText = vi.fn(async () => {})
    const prompt = vi.fn()
    expect(await copyText('https://x.example/a', { clipboard: { writeText } }, prompt)).toBe(true)
    expect(writeText).toHaveBeenCalledWith('https://x.example/a')
    expect(prompt).not.toHaveBeenCalled()
  })

  test('without a clipboard (plain http), shows the text in a prompt to copy by hand', async () => {
    const prompt = vi.fn()
    expect(await copyText('https://x.example/a', {}, prompt)).toBe(false)
    expect(await copyText('https://x.example/b', { clipboard: {} }, prompt)).toBe(false)
    expect(await copyText('cmd', undefined, prompt, 'Copy this command:')).toBe(false)
    expect(prompt.mock.calls).toEqual([
      ['Copy this link:', 'https://x.example/a'],
      ['Copy this link:', 'https://x.example/b'],
      ['Copy this command:', 'cmd'],
    ])
  })

  test('a refused write falls back to the prompt', async () => {
    const prompt = vi.fn()
    const writeText = async () => {
      throw new Error('NotAllowedError')
    }
    expect(await copyText('https://x.example/a', { clipboard: { writeText } }, prompt)).toBe(false)
    expect(prompt).toHaveBeenCalledWith('Copy this link:', 'https://x.example/a')
  })
})

describe('isAbortError', () => {
  test('recognises a cancelled share sheet', () => {
    const abort = new Error('cancelled')
    abort.name = 'AbortError'
    expect(isAbortError(abort)).toBe(true)
    expect(isAbortError(new Error('boom'))).toBe(false)
    expect(isAbortError('AbortError')).toBe(false)
  })
})
