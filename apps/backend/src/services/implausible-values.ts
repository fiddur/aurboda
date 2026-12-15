import type { Notifier, RaiseNotificationInput } from './notifications.ts'
import type { PlausibilityKind, Rejection } from './plausibility.ts'

import { auditWarn } from './audit-log.ts'
import { notifier } from './notifications.ts'
import { PLAUSIBILITY_LIMITS } from './plausibility.ts'

export type ImplausibleChannel = 'health_connect' | 'health_bridge'

export interface RejectionTally {
  kind: PlausibilityKind
  origin: string
  count: number
}

const ORIGIN_KEY_LENGTH = 200

const KIND_LABELS: Record<PlausibilityKind, string> = {
  hrv_rmssd: 'HRV (RMSSD)',
  hrv_sdnn: 'HRV (SDNN)',
  sleep_stages: 'Sleep stages',
}

const CHANNEL_LINKS: Record<ImplausibleChannel, string> = {
  health_bridge: '/data-sources/health-bridge',
  health_connect: '/data-sources/android-app',
}

const CHANNEL_NAMES: Record<ImplausibleChannel, string> = {
  health_bridge: 'Health Bridge',
  health_connect: 'Health Connect',
}

const pairKey = (r: Pick<Rejection, 'kind' | 'origin'>): string => `${r.kind}\u0000${r.origin}`

export const tallyRejections = (rejected: Rejection[]): RejectionTally[] => {
  const tally = new Map<string, RejectionTally>()
  for (const r of rejected) {
    const key = pairKey(r)
    const entry = tally.get(key)
    if (entry) entry.count++
    else tally.set(key, { count: 1, kind: r.kind, origin: r.origin })
  }
  return [...tally.values()].toSorted((a, b) =>
    a.kind === b.kind ? a.origin.localeCompare(b.origin) : a.kind.localeCompare(b.kind),
  )
}

const percent = (share: number): number => Math.round(share * 100)

const formatMs = (ms: number): string => String(Math.round(ms * 100) / 100)

const FOLLOW_UP =
  'Later ones from this app are only counted in the audit log. See “Plausibility limits” in the Health Connect docs, linked on this page.'

const rejectionBody = (r: Rejection): string => {
  const date = r.time.toISOString().slice(0, 10)
  if (r.kind === 'sleep_stages') {
    return `A sleep on ${date} had ${percent(r.value)} % of its sleep as deep sleep, more than the ${percent(r.limit)} % that can be true. The sleep is kept with its times and total, without the deep, light and REM split. ${FOLLOW_UP}`
  }
  const { max_ms, min_ms } = PLAUSIBILITY_LIMITS[r.kind]
  return `It wrote an HRV of ${formatMs(r.value)} ms on ${date}, outside the ${min_ms}–${max_ms} ms a person has, so the value was left out. ${FOLLOW_UP}`
}

export const implausibleNotification = (
  channel: ImplausibleChannel,
  r: Rejection,
): RaiseNotificationInput => {
  const origin = r.origin.slice(0, ORIGIN_KEY_LENGTH)
  const label = KIND_LABELS[r.kind]
  return {
    body: rejectionBody(r),
    data: {
      channel,
      kind: r.kind,
      limit: r.limit,
      origin: r.origin,
      time: r.time.toISOString(),
      value: r.value,
    },
    dedupe_key: `implausible_values:${channel}:${r.kind}:${origin}`,
    link: CHANNEL_LINKS[channel],
    title: `${label} from ${origin} ${r.kind === 'sleep_stages' ? 'were' : 'was'} left out`,
    type: 'implausible_values',
  }
}

export interface ImplausibleValueDeps {
  audit: (user: string, message: string, details: Record<string, unknown>) => Promise<void>
  raiseBestEffort: Notifier['raiseBestEffort']
  logError?: (message: string, error: unknown) => void
}

const auditMessage = (channel: ImplausibleChannel, context: string | undefined, count: number): string => {
  const where =
    channel === 'health_connect' && context ? `Health Connect ${context}` : `${CHANNEL_NAMES[channel]} batch`
  return `${where}: left out ${count} implausible value${count === 1 ? '' : 's'}`
}

/**
 * Writes one audit-log line for an upload's rejections and raises `implausible_values` for the first rejection
 * of each kind and app; the dedupe key turns every later one into a no-op. Best-effort: never throws.
 */
export const reportImplausibleValues =
  (deps: ImplausibleValueDeps) =>
  async (
    user: string,
    channel: ImplausibleChannel,
    context: string | undefined,
    rejected: Rejection[],
  ): Promise<void> => {
    if (rejected.length === 0) return
    const logError = deps.logError ?? ((message, error) => console.error(message, error))
    try {
      await deps.audit(user, auditMessage(channel, context, rejected.length), {
        record_type: context,
        rejected: tallyRejections(rejected),
        source: channel,
      })
      const seen = new Set<string>()
      for (const r of rejected) {
        const key = pairKey(r)
        if (seen.has(key)) continue
        seen.add(key)
        await deps.raiseBestEffort(user, implausibleNotification(channel, r))
      }
    } catch (error) {
      logError(`⚠️ Could not report implausible values for ${user}:`, error)
    }
  }

export const defaultImplausibleValueDeps: ImplausibleValueDeps = {
  audit: (user, message, details) => auditWarn(user, 'sync', message, details),
  raiseBestEffort: (user, input) => notifier.raiseBestEffort(user, input),
}
