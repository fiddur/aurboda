import type { HealthBridgeDevice } from '@aurboda/api-spec'

import { formatDistance } from 'date-fns'

import { absoluteApiUrl } from '../../components/activitywatch-install'
import { canParseUrl } from '../../utils/canParseUrl'

export type PairingHostProblem = 'loopback' | 'plain_http_name'

/** Where the iPhone reaches the API: the web app's API base, made absolute against the page. */
export const pairingServerUrl = (apiUrl: string, location: { origin: string }): string =>
  absoluteApiUrl(apiUrl, location.origin)

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/

/** `*.localhost` names resolve to loopback too (RFC 6761). */
const isLoopback = (host: string): boolean =>
  host === 'localhost' ||
  host.endsWith('.localhost') ||
  host === '[::1]' ||
  host === '0.0.0.0' ||
  (IPV4.test(host) && host.startsWith('127.'))

/** iOS allows plain HTTP only to IP addresses, `.local` names and single-label host names. */
const isPlainHttpName = (url: URL): boolean =>
  url.protocol === 'http:' &&
  !IPV4.test(url.hostname) &&
  !url.hostname.startsWith('[') &&
  !url.hostname.endsWith('.local') &&
  url.hostname.includes('.')

export const pairingHostProblem = (serverUrl: string): PairingHostProblem | null => {
  if (!canParseUrl(serverUrl)) return null
  const url = new URL(serverUrl)
  if (isLoopback(url.hostname)) return 'loopback'
  if (isPlainHttpName(url)) return 'plain_http_name'
  return null
}

export const lastSeenText = (lastUsedAt: string | null, now: Date): string =>
  lastUsedAt ? `last seen ${formatDistance(new Date(lastUsedAt), now, { addSuffix: true })}` : 'not seen yet'

const newestSeen = (devices: readonly HealthBridgeDevice[]): string | null =>
  devices.reduce<string | null>(
    (newest, d) =>
      d.last_used_at && (!newest || Date.parse(d.last_used_at) > Date.parse(newest))
        ? d.last_used_at
        : newest,
    null,
  )

export const pairedStatus = (
  devices: readonly HealthBridgeDevice[],
  now: Date,
): { connected: boolean; label: string } => {
  if (devices.length === 0) return { connected: false, label: 'No iPhone paired' }
  const count = devices.length === 1 ? '1 iPhone' : `${devices.length} iPhones`
  return { connected: true, label: `${count} paired, ${lastSeenText(newestSeen(devices), now)}` }
}

/** Each device's `paired_at` by id, to tell a pairing that happens while a code is showing. */
export type DeviceSnapshot = Readonly<Record<string, string>>

export const deviceSnapshot = (devices: readonly HealthBridgeDevice[]): DeviceSnapshot =>
  Object.fromEntries(devices.map((d) => [d.id, d.paired_at]))

/** Pairing an installation again keeps its row and moves `paired_at`, so that counts too. */
export const newlyPairedDevice = (
  before: DeviceSnapshot,
  devices: readonly HealthBridgeDevice[],
): HealthBridgeDevice | null =>
  devices.find((d) => !Object.hasOwn(before, d.id) || before[d.id] !== d.paired_at) ?? null
