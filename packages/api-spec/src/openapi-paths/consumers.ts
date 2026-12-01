import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

export type Consumer = 'android' | 'web'

export type ConsumerOperations = Readonly<Record<Consumer, readonly string[]>>

export const CONSUMERS_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../endpoint-consumers.json',
)

/** `endpoint-consumers.json`, which the scanners in `src/endpoint-consumers.ts` write from the apps' source. */
export const readConsumerOperations = (file = CONSUMERS_FILE): ConsumerOperations =>
  JSON.parse(fs.readFileSync(file, 'utf8')) as ConsumerOperations

const CONSUMERS: readonly Consumer[] = ['android', 'web']

/**
 * Marks each operation a client calls with `x-consumers`. An operation the file names but the
 * document lacks is skipped: the consumers test reports the stale file, and generation must still
 * run so it can be rewritten.
 */
export const applyConsumers = <D extends { paths?: object }>(
  document: D,
  consumers: ConsumerOperations = readConsumerOperations(),
): D => {
  const byOperation = new Map<string, Consumer[]>()
  for (const consumer of CONSUMERS) {
    for (const key of consumers[consumer]) byOperation.set(key, [...(byOperation.get(key) ?? []), consumer])
  }
  const paths = (document.paths ?? {}) as Record<string, Record<string, Record<string, unknown> | undefined>>
  for (const [key, list] of byOperation) {
    const space = key.indexOf(' ')
    const operation = paths[key.slice(space + 1)]?.[key.slice(0, space).toLowerCase()]
    if (operation) operation['x-consumers'] = [...list].sort()
  }
  return document
}
