import { Worker } from 'node:worker_threads'

import type {
  RegexJobAnswer,
  RegexJobInput,
  RegexJobKind,
  RegexJobMessage,
  UserPattern,
} from './user-regex-jobs.ts'

import { keyedSerial } from './keyed-serial.ts'
import { createRecentKeys } from './recent-keys.ts'
import { createWorkerPool, type WorkerPoolOptions } from './worker-pool.ts'

export type { UserPattern } from './user-regex-jobs.ts'

export type PatternFailure = 'invalid' | 'timeout'

export interface PatternMatches {
  /** The patterns that could not be answered, by index; they match nothing. */
  failed: Map<number, PatternFailure>
  /** For each record, the indexes of the patterns that match any of its fields, ascending. */
  matches: number[][]
}

export interface StrippedStrings {
  failed?: PatternFailure
  strings: string[]
}

/**
 * Runs user-written JavaScript regular expressions, whose running time can be exponential in the
 * input, without holding up the event loop. A bad pattern is reported, never thrown.
 */
export interface UserRegexRunner {
  matchRecords: (
    user: string,
    patterns: readonly UserPattern[],
    records: readonly (readonly string[])[],
  ) => Promise<PatternMatches>
  /** Each string with every match of the pattern removed; the strings unchanged when it failed. */
  stripMatches: (user: string, pattern: UserPattern, strings: readonly string[]) => Promise<StrippedStrings>
}

const BASE_MS = 1000
const PER_TEST_US = 5
const MAX_JOB_MS = 10_000
const MAX_WORKERS = 2
const IDLE_MS = 30_000
/** After this many patterns of a job have timed out alone, the rest get one last run together. */
const MAX_TIMEOUTS_PER_JOB = 3
/** How long patterns are tried one by one: many that each end just inside their limit add up too. */
const MAX_ONE_BY_ONE_MS = 15_000
/** How long a user's pattern that timed out is answered so without being run. */
const SLOW_PATTERN_TTL_MS = 10 * 60_000

const startUserRegexWorker = () =>
  new Worker(new URL('./user-regex-worker.ts', import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  })

export interface UserRegexOptions extends Partial<Omit<WorkerPoolOptions, 'name'>> {
  baseMs?: number
  now?: () => number
}

export const createUserRegexRunner = ({
  baseMs = BASE_MS,
  idleMs = IDLE_MS,
  maxWorkers = MAX_WORKERS,
  now = Date.now,
  startWorker = startUserRegexWorker,
}: UserRegexOptions = {}): UserRegexRunner => {
  const runJob = createWorkerPool<RegexJobMessage, unknown>({
    idleMs,
    maxWorkers,
    name: 'regular expression',
    startWorker,
  })
  const run = <K extends RegexJobKind>(kind: K, input: RegexJobInput<K>, jobLimitMs: number) =>
    runJob({ input, kind }, jobLimitMs) as Promise<RegexJobAnswer<K> | 'timeout'>
  const serially = keyedSerial()
  const limitMs = (tests: number) => Math.min(MAX_JOB_MS, baseMs + (tests * PER_TEST_US) / 1000)

  const slowPatterns = createRecentKeys({ now, ttlMs: SLOW_PATTERN_TTL_MS })
  const slowKey = (user: string, { flags, source }: UserPattern) => JSON.stringify([user, flags, source])

  const matchAll = async (
    user: string,
    patterns: readonly UserPattern[],
    records: readonly (readonly string[])[],
    fieldCount: number,
  ): Promise<PatternMatches> => {
    const failed: PatternMatches['failed'] = new Map()
    const matches: number[][] = records.map(() => [])

    /** Records what these patterns, run as one job, answer; false when they took too long. */
    const answered = async (indexes: number[]): Promise<boolean> => {
      const answer = await run(
        'match',
        { patterns: indexes.map((i) => patterns[i]), records },
        limitMs(indexes.length * fieldCount),
      )
      if (answer === 'timeout') return false
      for (const n of answer.invalid) failed.set(indexes[n], 'invalid')
      answer.matches.forEach((hits, record) => {
        for (const n of hits) matches[record].push(indexes[n])
      })
      return true
    }
    const giveUpOn = (indexes: number[]) => {
      for (const i of indexes) {
        failed.set(i, 'timeout')
        slowPatterns.add(slowKey(user, patterns[i]))
      }
    }

    const untried: number[] = []
    patterns.forEach((pattern, i) => {
      if (slowPatterns.has(slowKey(user, pattern))) failed.set(i, 'timeout')
      else untried.push(i)
    })
    if (untried.length === 0 || (await answered(untried))) return { failed, matches }
    if (untried.length === 1) {
      giveUpOn(untried)
      return { failed, matches }
    }

    let timeouts = 0
    const oneByOneUntil = now() + MAX_ONE_BY_ONE_MS
    while (untried.length > 0) {
      const alone = timeouts < MAX_TIMEOUTS_PER_JOB && now() < oneByOneUntil
      const next = untried.splice(0, alone ? 1 : untried.length)
      if (await answered(next)) continue
      giveUpOn(next)
      timeouts++
    }
    return { failed, matches }
  }

  return {
    matchRecords: async (user, patterns, records) => {
      const fieldCount = records.reduce((sum, fields) => sum + fields.length, 0)
      if (patterns.length === 0 || fieldCount === 0) {
        return { failed: new Map(), matches: records.map(() => []) }
      }
      return serially(user, () => matchAll(user, patterns, records, fieldCount))
    },
    stripMatches: async (user, pattern, strings) => {
      if (strings.length === 0) return { strings: [] }
      return serially(user, async () => {
        const key = slowKey(user, pattern)
        if (slowPatterns.has(key)) return { failed: 'timeout', strings: [...strings] }
        const answer = await run('strip', { pattern, strings }, limitMs(strings.length))
        if (answer === 'timeout') {
          slowPatterns.add(key)
          return { failed: 'timeout', strings: [...strings] }
        }
        return answer === null ? { failed: 'invalid', strings: [...strings] } : { strings: answer }
      })
    },
  }
}

export const userRegex = createUserRegexRunner()
