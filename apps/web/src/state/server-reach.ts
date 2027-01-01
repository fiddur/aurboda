import type { AxiosInstance } from 'axios'

import { type ReadonlySignal, signal } from '@preact/signals'
import axios from 'axios'

import { API_URL } from '../config'

export const FIRST_PROBE_MS = 2_000
export const PROBE_EVERY_MS = 15_000
const PROBE_TIMEOUT_MS = 5_000

const GATEWAY_STATUSES = new Set([502, 503, 504])

/** What browsers say when `fetch` got no answer. Any other `TypeError` is a mistake in the code. */
const NO_FETCH_ANSWER = /failed to fetch|fetch failed|networkerror|load failed|network connection|offline/i

const isApiAnswer = (body: unknown): boolean =>
  typeof body === 'object' && body !== null && ('success' in body || 'error' in body)

/**
 * A 502, 503 or 504 from what stands in front of the server. The server answers these itself too, with its own
 * JSON, when something behind it fails (Home Assistant, a recipe site).
 */
export const isGatewayFailure = ({ data, status }: { data: unknown; status: number }): boolean =>
  GATEWAY_STATUSES.has(status) && !isApiAnswer(data)

/** Whether a request failed without an answer from the server. Follows `cause`, and a cancelled request is none. */
export const isUnreachable = (error: unknown): boolean => {
  if (axios.isCancel(error)) return false
  if (axios.isAxiosError(error)) return !error.response || isGatewayFailure(error.response)
  if (!(error instanceof Error) || error.name === 'AbortError') return false
  if (error instanceof TypeError && NO_FETCH_ANSWER.test(error.message)) return true
  return isUnreachable(error.cause)
}

/** For a query that makes do without a part that failed: an answer stands in for the part, an outage does not. */
export const unlessUnreachable =
  <T>(fallback: T) =>
  (error: unknown): T => {
    if (isUnreachable(error)) throw error
    return fallback
  }

export interface ServerReachDeps {
  /** Resolves to whether the server answered. Does not reject. */
  probe: () => Promise<boolean>
  setTimer: (callback: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
  visible: () => boolean
}

export interface ServerReach {
  reachable: ReadonlySignal<boolean>
  /** An answer came, to any request. */
  answered: () => void
  /** Asks the server now, once at a time. Resolves to whether it answered. */
  check: () => Promise<boolean>
  /** Calls `listener` whenever the server answers again. */
  onBack: (listener: () => void) => () => void
}

/**
 * Whether the server can be reached. Only a probe without an answer says that it cannot: a request that got none
 * may have been stopped by a blocker, or by a gateway that waited too long for that one, and to give up on the
 * server for it would load everything again as soon as the next request is answered.
 */
export const createServerReach = ({ clearTimer, probe, setTimer, visible }: ServerReachDeps): ServerReach => {
  const reachable = signal(true)
  const listeners = new Set<() => void>()
  let timer: { handle: unknown } | null = null
  let probing: Promise<boolean> | null = null
  let answers = 0

  const stopTimer = () => {
    if (timer) clearTimer(timer.handle)
    timer = null
  }

  const answered = () => {
    answers += 1
    stopTimer()
    if (reachable.value) return
    reachable.value = true
    for (const listener of listeners) listener()
  }

  const unanswered = () => {
    const wait = reachable.value ? FIRST_PROBE_MS : PROBE_EVERY_MS
    reachable.value = false
    stopTimer()
    timer = {
      handle: setTimer(() => {
        timer = null
        if (visible()) void check()
      }, wait),
    }
  }

  const ask = async (): Promise<boolean> => {
    const before = answers
    const ok = await probe()
    if (ok || answers !== before) answered()
    else unanswered()
    return reachable.value
  }

  const check = (): Promise<boolean> => {
    probing ??= ask().finally(() => {
      probing = null
    })
    return probing
  }

  return {
    answered,
    check,
    onBack: (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    reachable,
  }
}

const bodyOf = async (response: Response): Promise<unknown> => {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

/** Without a token, and past axios, whose interceptors report to the reach themselves. */
export const probeStatus = async (url: string): Promise<boolean> => {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal })
    if (!GATEWAY_STATUSES.has(response.status)) return true
    return !isGatewayFailure({ data: await bodyOf(response), status: response.status })
  } catch {
    return false
  } finally {
    clearTimeout(timeout)
  }
}

export const serverReach = createServerReach({
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  probe: () => probeStatus(`${API_URL}/status`),
  setTimer: (callback, ms) => setTimeout(callback, ms),
  visible: () => document.visibilityState === 'visible',
})

/** Reports every answer to `reach`, and has it look when a request got none. */
export const reportAnswers = (client: AxiosInstance, reach: ServerReach): void => {
  const report = (answer: boolean) => {
    if (answer) reach.answered()
    else if (reach.reachable.value) void reach.check()
  }
  client.interceptors.response.use(
    (response) => {
      report(!isGatewayFailure(response))
      return response
    },
    (error: unknown) => {
      if (isUnreachable(error)) report(false)
      else if (axios.isAxiosError(error) && error.response) report(true)
      return Promise.reject(error)
    },
  )
}

/** Looks at the times the browser knows of a change. `offline` too: a server on the same machine still answers. */
export const watchConnection = (reach: ServerReach): void => {
  const lookAgain = () => {
    if (!reach.reachable.value) void reach.check()
  }
  window.addEventListener('online', lookAgain)
  window.addEventListener('offline', () => void reach.check())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') lookAgain()
  })
}

/** A query's `retry`: up to `times` more after a failure, but not while the server cannot be reached. */
export const retryUpTo =
  (times: number) =>
  (failures: number, error: Error): boolean =>
    failures < times && (serverReach.reachable.value || !isUnreachable(error))
