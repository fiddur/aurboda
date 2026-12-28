import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

test('the entry module imports zod-jitless before anything else', () => {
  const entry = readFileSync(new URL('./index.tsx', import.meta.url), 'utf-8')
  expect(entry.match(/^import .*$/m)?.[0]).toBe("import './zod-jitless.js'")
})

test('web and api-spec pin the same zod, so the setting reaches the module the schemas use', () => {
  const zodOf = (path: string) =>
    JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf-8')).dependencies.zod
  const version = zodOf('../package.json')
  expect(version).toMatch(/^\d+\.\d+\.\d+$/)
  expect(zodOf('../../../packages/api-spec/package.json')).toBe(version)
})
