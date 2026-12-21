import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const srcDir = fileURLToPath(new URL('.', import.meta.url))

const fakeLinks = [
  /onClick=\{\(\) => route\(/,
  /role="link"|'role', 'link'/,
  /<tr\b[^>]*\bonClick=\{[^}]*\b(route\(|location\.)/,
]

const isTest = (name: string): boolean => /\.test\.tsx?$/.test(name)

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(entry.name) && !isTest(entry.name) ? [path] : []
  })

describe('web links', () => {
  it('navigates with real links, not click handlers', () => {
    const offenders = sourceFiles(srcDir).flatMap((path) => {
      const file = relative(srcDir, path).split('\\').join('/')
      return readFileSync(path, 'utf8')
        .split('\n')
        .flatMap((line, i) =>
          fakeLinks.some((pattern) => pattern.test(line)) ? [`${file}:${i + 1}: ${line.trim()}`] : [],
        )
    })

    expect(
      offenders,
      'Use a real <a href> so middle-click, open in new tab, copy link and bookmarks work; see issue #2510.',
    ).toEqual([])
  })
})
