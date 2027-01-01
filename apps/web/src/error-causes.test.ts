import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const srcDir = fileURLToPath(new URL('.', import.meta.url))

const REWRAPPED = /new Error\(\s*apiErrorMessage\(/g

const sourceFiles = readdirSync(srcDir, { encoding: 'utf8', recursive: true }).filter(
  (name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name),
)

/** The arguments of the call that starts at `start`, up to its closing bracket. */
const callAt = (code: string, start: number): string => {
  let depth = 0
  for (let i = code.indexOf('(', start); i < code.length; i += 1) {
    if (code[i] === '(') depth += 1
    if (code[i] === ')') depth -= 1
    if (depth === 0) return code.slice(start, i + 1)
  }
  return code.slice(start)
}

it('an error that is put into other words keeps the first one as its cause', () => {
  const found = sourceFiles.flatMap((name) => {
    const code = readFileSync(join(srcDir, name), 'utf8')
    return [...code.matchAll(REWRAPPED)].map(({ index }) => ({
      call: callAt(code, index),
      file: relative(srcDir, join(srcDir, name)),
    }))
  })
  expect(found.length).toBeGreaterThan(20)
  expect(
    found.filter(({ call }) => !/\{\s*cause\b/.test(call)),
    'Pass `{ cause: error }`: without it nothing can tell that the server was not reached (state/server-reach.ts), and the page shows the error instead of what was kept.',
  ).toEqual([])
})
