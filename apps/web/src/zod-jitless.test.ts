import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

test('the entry module imports zod-jitless before anything else', () => {
  const entry = readFileSync(new URL('./index.tsx', import.meta.url), 'utf-8')
  expect(entry.match(/^import .*$/m)?.[0]).toBe("import './zod-jitless.js'")
})
