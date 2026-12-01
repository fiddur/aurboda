import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { DiscoveredRoute, ManualMount } from './backend-routes.ts'

const here = path.dirname(fileURLToPath(import.meta.url))

export const BACKEND_SRC = path.resolve(here, '../../../apps/backend/src')
export const GAPS_FILE = path.resolve(here, '../undocumented-routes.json')

export const MANUAL_MOUNTS: readonly ManualMount[] = [
  // webhooks-setup.ts mounts it behind a closure (ouraWebhookManager.handleWebhookRequest) that swaps it at runtime.
  {
    factory: 'createOuraWebhookRouter',
    file: 'integrations/oura/webhook-router.ts',
    prefix: '/webhooks/oura',
  },
]

/** Backend routes no OpenAPI path can express, each with the reason it stays out of the spec. */
export const UNDOCUMENTED_BY_DESIGN: readonly { entry: string; reason: string }[] = [
  {
    entry: 'GET /^\\/u\\//',
    reason: 'A RegExp catch-all: the HTML shell for any other /u/* path the named /u/ routes do not match',
  },
]

/** The backend's entries without those documented as left out by design. */
export const withoutUndocumentedByDesign = (backend: string[]): string[] => {
  const excluded = new Set(UNDOCUMENTED_BY_DESIGN.map(({ entry }) => entry))
  return backend.filter((entry) => !excluded.has(entry))
}

const SPEC_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const

/** `GET /a/{id}`: Express `:id` written the OpenAPI way, the backend's own name kept. */
export const routeEntry = (route: Pick<DiscoveredRoute, 'method' | 'path'>) =>
  `${route.method} ${route.path.replaceAll(/:([A-Za-z_$][\w$]*)/g, '{$1}')}`

/** What two entries are compared by: parameter names may differ. */
export const matchKey = (entry: string) => entry.replaceAll(/\{[^}]*\}/g, '{}')

export const specEntries = (paths: Record<string, unknown> | undefined): string[] =>
  Object.entries(paths ?? {}).flatMap(([p, item]) =>
    SPEC_METHODS.filter((m) => (item as Record<string, unknown>)[m] !== undefined).map(
      (m) => `${m.toUpperCase()} ${p}`,
    ),
  )

export interface KnownGaps {
  /** Backend routes the spec does not document yet. */
  undocumented: string[]
  /** Spec operations the backend does not serve. */
  spec_only: string[]
}

export const readKnownGaps = (file = GAPS_FILE): KnownGaps =>
  JSON.parse(fs.readFileSync(file, 'utf8')) as KnownGaps

const sortedUnique = (entries: string[]) => [...new Set(entries)].sort()

/** The gaps as they are now: what `undocumented-routes.json` would hold if regenerated. */
export const currentGaps = (backend: string[], spec: string[]): KnownGaps => {
  const backendKeys = new Set(backend.map(matchKey))
  const specKeys = new Set(spec.map(matchKey))
  return {
    undocumented: sortedUnique(backend.filter((e) => !specKeys.has(matchKey(e)))),
    spec_only: sortedUnique(spec.filter((e) => !backendKeys.has(matchKey(e)))),
  }
}

export interface GapDiff {
  /** In the current gaps, not in the file. */
  added: string[]
  /** In the file, not in the current gaps. */
  stale: string[]
}

export const diffGaps = (current: string[], known: string[]): GapDiff => {
  const currentKeys = new Set(current.map(matchKey))
  const knownKeys = new Set(known.map(matchKey))
  return {
    added: current.filter((e) => !knownKeys.has(matchKey(e))),
    stale: known.filter((e) => !currentKeys.has(matchKey(e))),
  }
}
