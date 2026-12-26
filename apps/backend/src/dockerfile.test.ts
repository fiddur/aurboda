import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf-8')

const dockerfile = read('Dockerfile')

describe('Dockerfile', () => {
  test('installs the pnpm that package.json pins', () => {
    const { packageManager } = JSON.parse(read('package.json')) as { packageManager: string }
    expect(dockerfile.match(/\bpnpm@\S+/g)).toEqual([packageManager, packageManager])
  })

  test('builds every stage from one base image, pinned by digest', () => {
    const bases = [...dockerfile.matchAll(/^FROM\s+(\S+)/gm)].map(([, base]) => base)
    expect(bases).toHaveLength(2)
    expect(new Set(bases).size).toBe(1)
    expect(bases[0]).toMatch(/^node:\d+-alpine@sha256:[0-9a-f]{64}$/)
  })

  test('ships production dependencies only', () => {
    const [, production = ''] = dockerfile.split(/^# Production stage$/m)
    expect(production.match(/pnpm install .*/g)).toEqual(['pnpm install --frozen-lockfile --prod'])
  })
})
