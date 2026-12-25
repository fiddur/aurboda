import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const srcDir = fileURLToPath(new URL('.', import.meta.url))

const rawHtmlSinks = [
  /\.innerHTML\s*=/,
  /\.outerHTML\s*=/,
  /insertAdjacentHTML\(/,
  /document\.write\(/,
  /\.html\(/,
]

const allowedFiles = new Set([
  // The tooltip assignments, fed by the Timeline builders that escape every data value.
  'pages/Timeline/index.tsx',
])

const isTest = (name: string): boolean => /\.test\.tsx?$/.test(name)

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(entry.name) && !isTest(entry.name) ? [path] : []
  })

describe('raw HTML sinks', () => {
  it('assigns HTML strings only in the allow-listed files', () => {
    const offenders = sourceFiles(srcDir).flatMap((path) => {
      const file = relative(srcDir, path).split('\\').join('/')
      if (allowedFiles.has(file)) return []
      return readFileSync(path, 'utf8')
        .split('\n')
        .flatMap((line, i) =>
          rawHtmlSinks.some((pattern) => pattern.test(line)) ? [`${file}:${i + 1}: ${line.trim()}`] : [],
        )
    })

    expect(
      offenders,
      'Build DOM nodes with textContent instead, or escape every data value through escapeHtml (pages/Timeline/formatting.ts) and add the file to allowedFiles with a reason.',
    ).toEqual([])
  })
})
