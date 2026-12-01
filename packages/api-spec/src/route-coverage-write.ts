/** Rewrites undocumented-routes.json from the current difference: pnpm routes:gaps */

import * as fs from 'node:fs'

import { discoverBackendRoutes } from './backend-routes.ts'
import { openApiDocument } from './openapi-document.ts'
import {
  BACKEND_SRC,
  currentGaps,
  GAPS_FILE,
  MANUAL_MOUNTS,
  routeEntry,
  specEntries,
  withoutUndocumentedByDesign,
} from './route-coverage.ts'

const { problems, routes } = discoverBackendRoutes(BACKEND_SRC, { manualMounts: MANUAL_MOUNTS })
if (problems.length > 0) {
  console.error(`Not written: the backend's routes could not all be read:\n  ${problems.join('\n  ')}`)
  process.exit(1)
}

const gaps = currentGaps(
  withoutUndocumentedByDesign(routes.map(routeEntry)),
  specEntries(openApiDocument.paths),
)
fs.writeFileSync(GAPS_FILE, `${JSON.stringify(gaps, null, 2)}\n`)
console.info(
  `Wrote ${GAPS_FILE}: ${gaps.undocumented.length} undocumented, ${gaps.spec_only.length} spec-only`,
)
