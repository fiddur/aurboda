import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import { describe, expect, it, onTestFinished } from 'vitest'

import { type OfflineFiles, offlineFiles, offlineFilesOf, PLAIN_FILES } from './offline-files-plugin'

const chunk = (isEntry = false) => ({ isEntry, type: 'chunk' as const })
const asset = { type: 'asset' as const }

describe('offlineFilesOf', () => {
  it('lists the code and the styles, without source maps and what else is served', () => {
    expect(
      offlineFilesOf({
        'apispec/scalar.js': asset,
        'assets/Goals-b.js': chunk(),
        'assets/Goals-b.js.map': asset,
        'assets/index-a.css': asset,
        'assets/index-a.js': chunk(true),
        'index.html': asset,
      }),
    ).toEqual({
      entry: '/assets/index-a.js',
      files: ['/assets/Goals-b.js', '/assets/index-a.css', '/assets/index-a.js', ...PLAIN_FILES],
    })
  })

  it('fails the build where it is not clear what starts the app', () => {
    expect(() => offlineFilesOf({ 'assets/a.js': chunk() })).toThrow('got 0')
    expect(() => offlineFilesOf({ 'assets/a.js': chunk(true), 'assets/b.js': chunk(true) })).toThrow('got 2')
  })
})

it('lists files that are there', () => {
  for (const path of PLAIN_FILES) {
    expect(existsSync(new URL(`public${path}`, import.meta.url)), path).toBe(true)
  }
})

it('emits the list with every file of a build in it, the styles too', async () => {
  const root = mkdtempSync(join(tmpdir(), 'offline-files-'))
  onTestFinished(() => rmSync(root, { recursive: true }))
  const sources = {
    'index.html': '<!doctype html><script type="module" src="/main.js"></script>',
    'main.css': 'body { color: red }',
    'main.js': "import './main.css'\nvoid import('./page.js').then(({ page }) => page())",
    'page.css': 'p { color: blue }',
    'page.js': "import './page.css'\nexport const page = () => document.write('page')",
  }
  for (const [name, source] of Object.entries(sources)) writeFileSync(join(root, name), source)
  const result = await build({
    build: { sourcemap: true, write: false },
    configFile: false,
    logLevel: 'silent',
    plugins: [offlineFiles()],
    root,
  })
  if (Array.isArray(result) || !('output' in result)) throw new Error('Expected one build')
  const names = result.output.map(({ fileName }) => `/${fileName}`)
  const list = result.output.find(({ fileName }) => fileName === 'offline-files.json')
  if (list?.type !== 'asset') throw new Error('No list')
  const { entry, files } = JSON.parse(String(list.source)) as OfflineFiles
  expect(files.filter((path) => path.startsWith('/assets/'))).toEqual(
    names.filter((name) => name.startsWith('/assets/') && !name.endsWith('.map')).sort(),
  )
  expect(files.filter((path) => path.endsWith('.css'))).toHaveLength(2)
  const page = result.output.find(({ fileName }) => fileName === 'index.html')
  expect(page?.type === 'asset' && String(page.source)).toContain(`src="${entry}"`)
})
