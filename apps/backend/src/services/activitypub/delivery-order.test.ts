import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

import { orderedFrom } from './delivery-order.ts'

const SRC = fileURLToPath(new URL('../../', import.meta.url))
const CALL = '.sendActivity('

const sourceFiles = (): string[] =>
  (readdirSync(SRC, { recursive: true }) as string[])
    .map((file) => file.split('\\').join('/'))
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.startsWith('test/'))

const isCommentLine = (line: string): boolean => {
  const trimmed = line.trim()
  return trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('//')
}

const argumentsFrom = (text: string, open: number): string => {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) return text.slice(open, i + 1)
  }
  return text.slice(open)
}

const unorderedSends = (file: string): string[] => {
  const text = readFileSync(join(SRC, file), 'utf8')
  const offenders: string[] = []
  for (let at = text.indexOf(CALL); at !== -1; at = text.indexOf(CALL, at + 1)) {
    const lineStart = text.lastIndexOf('\n', at) + 1
    const lineEnd = text.indexOf('\n', at)
    if (isCommentLine(text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd))) continue
    if (argumentsFrom(text, at + CALL.length - 1).includes('orderedFrom(')) continue
    offenders.push(`${file}:${text.slice(0, at).split('\n').length}`)
  }
  return offenders
}

describe('orderedFrom', () => {
  test('keys a delivery by its sender actor', () => {
    const ctx = { getActorUri: (id: string) => new URL(`https://aurboda.test/users/${id}`) }
    expect(orderedFrom(ctx, 'alice')).toEqual({ orderingKey: 'https://aurboda.test/users/alice' })
  })

  test('every send in the backend passes an ordering key', () => {
    const files = sourceFiles()
    expect(files).toContain('services/activitypub/deliver.ts')
    expect(files.flatMap(unorderedSends)).toEqual([])
  })
})
