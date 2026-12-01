/** Rewrites endpoint-consumers.json from the apps' source: pnpm consumers:write */

import * as fs from 'node:fs'

import { CONSUMERS_FILE, scanConsumers } from './endpoint-consumers.ts'

const { consumers, problems } = scanConsumers()
if (problems.length > 0) {
  console.error(`Not written: some client calls could not be resolved:\n  ${problems.join('\n  ')}`)
  process.exit(1)
}

fs.writeFileSync(CONSUMERS_FILE, `${JSON.stringify(consumers, null, 2)}\n`)
console.info(
  `Wrote ${CONSUMERS_FILE}: ${consumers.web.length} operations used by web, ${consumers.android.length} by android`,
)
