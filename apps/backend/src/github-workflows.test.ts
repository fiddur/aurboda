import { globSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { isMap, isPair, isScalar, parseDocument, visit } from 'yaml'

const PINNED = /^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40} # v\d+(\.\d+)*$/
const SECRET = /\$\{\{[^}]*\bsecrets\b/

const inspect = (source: string) => {
  const document = parseDocument(source)
  const uses: string[] = []
  const scripts: string[] = []
  visit(document, {
    Pair: (_, { key, value }) => {
      if (!isScalar(key) || !isScalar(value)) return
      if (key.value === 'uses') uses.push(`${value.value}${value.comment ? ` #${value.comment}` : ''}`)
      if (key.value === 'run') scripts.push(String(value.value))
    },
  })
  return {
    errors: document.errors.map(({ message }) => message),
    hasPermissions:
      isMap(document.contents) &&
      document.contents.items.some(
        (item) => isPair(item) && isScalar(item.key) && item.key.value === 'permissions',
      ),
    scriptsWithSecrets: scripts.filter((script) => SECRET.test(script)),
    unpinned: uses.filter((ref) => !ref.startsWith('./') && !PINNED.test(ref)),
    uses,
  }
}

const directory = fileURLToPath(new URL('../../../.github/workflows/', import.meta.url))
interface Job {
  steps?: { id?: string; run?: string; uses?: string; with?: Record<string, unknown> }[]
}
const jobsOf = (source: string) => Object.entries<Job>(parseDocument(source).toJS().jobs)

const workflows = globSync('*.{yml,yaml}', { cwd: directory })
  .sort()
  .map((path) => {
    const source = readFileSync(`${directory}${path}`, 'utf8')
    return { jobs: jobsOf(source), name: basename(path), ...inspect(source) }
  })

describe('the check itself', () => {
  const sha = 'a'.repeat(40)
  const workflow = (uses: string, run = 'true') =>
    inspect(`jobs:\n  a:\n    steps:\n      - uses: ${uses}\n      - run: |\n          ${run}\n`)

  test.each(['actions/checkout@v7', `actions/checkout@${sha}`, `actions/checkout@${sha.slice(1)} # v7.0.1`])(
    'refuses %s',
    (ref) => expect(workflow(ref).unpinned).toEqual([ref]),
  )

  test.each([`actions/checkout@${sha} # v7.0.1`, `gradle/actions/setup-gradle@${sha} # v6`, './local.yml'])(
    'accepts %s',
    (ref) => expect(workflow(ref).unpinned).toEqual([]),
  )

  test('finds a secret in a script and a missing permissions key', () => {
    const script = 'echo "${{ secrets.TOKEN }}"'
    expect(workflow('./local.yml', script).scriptsWithSecrets).toEqual([`${script}\n`])
    expect(workflow('./local.yml').hasPermissions).toBe(false)
  })
})

describe('.github/workflows', () => {
  test('are found, with their actions', () => {
    expect(workflows.length).toBeGreaterThan(0)
    expect(workflows.flatMap(({ uses }) => uses).length).toBeGreaterThan(0)
  })

  describe.each(workflows)('$name', ({ errors, hasPermissions, scriptsWithSecrets, unpinned }) => {
    test('parses', () => expect(errors).toEqual([]))
    test('pins every action to a commit, with its version as a comment', () => expect(unpinned).toEqual([]))
    test('sets permissions at the top level', () => expect(hasPermissions).toBe(true))
    test('passes secrets to scripts through env', () => expect(scriptsWithSecrets).toEqual([]))
  })

  test('every job that runs the Android tests restores the one cache for them', () => {
    const jobs = workflows
      .flatMap((workflow) =>
        workflow.jobs.map(([job, { steps = [] }]) => ({ name: `${workflow.name} ${job}`, steps })),
      )
      .filter(({ steps }) => steps.some(({ run }) => /gradlew .*Test\b/.test(run ?? '')))
    const using = (action: string) =>
      jobs.map(({ steps }) => steps.find(({ uses }) => uses?.startsWith(`${action}@`)))

    expect(jobs.map(({ name }) => name)).toEqual([
      'android-emulator.yml emulator',
      'android.yml test',
      'ci.yml android',
    ])
    for (const gradle of using('gradle/actions/setup-gradle')) {
      expect(gradle?.with).toEqual({ 'cache-disabled': true, 'cache-provider': 'basic' })
    }
    const [first, ...others] = using('actions/cache/restore')
    expect(first?.with?.key).toMatch(/^android-tests-/)
    for (const other of others) expect(other?.with).toEqual(first?.with)

    const id = others.at(-1)?.id
    expect(id).toBeDefined()
    expect(using('actions/cache/save').map((save) => save?.with)).toEqual([
      undefined,
      undefined,
      { key: `\${{ steps.${id}.outputs.cache-primary-key }}`, path: first?.with?.path },
    ])
  })
})
