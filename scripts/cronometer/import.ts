#!/usr/bin/env tsx
/**
 * Import Cronometer CSV export into Aurboda.
 *
 * Usage: pnpm tsx scripts/cronometer/import.ts <servings.csv> [dailysummary.csv]
 *
 * Reads auth from ~/.config/aurboda/config (AURBODA_BASE_URL, AURBODA_TOKEN).
 * Parses the files as POST /meals/import/cronometer does, with this machine's time zone, and stores each meal with
 * PUT /meals under an ID made from its day and group, so re-running is safe.
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'

import {
  parseCronometerCompletedDays,
  parseCronometerServings,
} from '../../apps/backend/src/services/cronometer-parse.ts'

const loadConfig = (): { baseUrl: string; token: string } => {
  const configPath = resolve(homedir(), '.config/aurboda/config')
  const content = readFileSync(configPath, 'utf-8')
  const vars: Record<string, string> = {}
  for (const line of content.split('\n')) {
    const match = line.match(/^(\w+)=["']?(.+?)["']?$/)
    if (match) vars[match[1]] = match[2]
  }
  if (!vars.AURBODA_BASE_URL || !vars.AURBODA_TOKEN) {
    throw new Error(`Missing AURBODA_BASE_URL or AURBODA_TOKEN in ${configPath}`)
  }
  return { baseUrl: vars.AURBODA_BASE_URL, token: vars.AURBODA_TOKEN }
}

const put = async (baseUrl: string, token: string, path: string, body?: unknown): Promise<void> => {
  const response = await fetch(`${baseUrl}/api${path}`, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    method: 'PUT',
  })
  if (!response.ok) throw new Error(`PUT ${path} failed (${response.status}): ${await response.text()}`)
}

const main = async () => {
  const args = process.argv.slice(2)
  if (args.length < 1) {
    console.error('Usage: pnpm tsx scripts/cronometer/import.ts <servings.csv> [dailysummary.csv]')
    process.exit(1)
  }

  const config = loadConfig()
  console.log(`Using API at ${config.baseUrl}`)

  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const servings = parseCronometerServings(readFileSync(resolve(args[0]), 'utf-8'), tz)
  if ('error' in servings) throw new Error(servings.error)
  const completed = args[1]
    ? parseCronometerCompletedDays(readFileSync(resolve(args[1]), 'utf-8'))
    : { days: [] }
  if ('error' in completed) throw new Error(completed.error)
  for (const error of servings.errors) console.error(`Skipped: ${error}`)
  console.log(`${servings.food_items} food rows, ${servings.meals.length} meals, times in ${tz}`)

  let imported = 0
  let failed = 0
  for (const { day, group, meal } of servings.meals) {
    try {
      await put(config.baseUrl, config.token, '/meals', meal)
      imported++
    } catch (err) {
      failed++
      console.error(`Failed: ${day} ${group}: ${err}`)
    }
  }
  console.log(`${imported} imported, ${failed} failed`)

  for (const day of completed.days) await put(config.baseUrl, config.token, `/meals/log-completed/${day}`)
  if (args[1]) console.log(`Marked ${completed.days.length} days as logging-complete`)
}

main().catch((err) => {
  console.error('Fatal:', err)
  process.exit(1)
})
