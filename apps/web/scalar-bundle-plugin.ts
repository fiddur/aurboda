import type { Plugin } from 'vite'

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** The viewer script of `/apispec`, whose page `packages/api-spec` generates. */
export const scalarBundle = (): Plugin => ({
  apply: 'build',
  generateBundle() {
    const bundle = new URL('./browser/standalone.js', import.meta.resolve('@scalar/api-reference'))
    this.emitFile({
      fileName: 'apispec/scalar.js',
      source: readFileSync(fileURLToPath(bundle)),
      type: 'asset',
    })
  },
  name: 'aurboda-scalar-bundle',
})
