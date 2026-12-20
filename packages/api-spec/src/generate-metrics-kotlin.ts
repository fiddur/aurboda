/**
 * Writes the dashboard's built-in metric list and the summed metrics as Kotlin, for the
 * Android Metric widget.
 *
 * Run with: pnpm generate:kotlin:metrics
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import { metricsKotlin } from './metrics-kotlin.ts'

const outFile = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../generated/kotlin/src/main/kotlin/net/aurboda/api/metrics/DashboardMetrics.kt',
)

fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, metricsKotlin())
console.info(`Wrote ${path.relative(process.cwd(), outFile)}`)
