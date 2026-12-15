import type { HealthBridgeDevice } from '@aurboda/api-spec'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { format } from 'date-fns'
import { useEffect, useState } from 'preact/hooks'

import { QrCode } from '../../components/QrCode'
import { useCopyLink } from '../../components/ShareControls'
import { API_URL } from '../../config'
import {
  apiErrorMessage,
  createHealthBridgePairing,
  listHealthBridgeDevices,
  revokeHealthBridgeDevice,
} from '../../state/api'
import { auth } from '../../state/auth'
import { docsUrl } from '../../utils/docs-url'
import {
  type DeviceSnapshot,
  deviceSnapshot,
  lastSeenText,
  newlyPairedDevice,
  pairedStatus,
  pairingHostProblem,
  pairingServerUrl,
} from './healthBridgePairing'
import { DataTypesList, LoginRequired, OverlapNote, StaleAlertField, StatusBanner } from './shared'
import './healthBridge.scss'
import './style.css'

const DATA_TYPES = [
  'Heart rate',
  'HRV',
  'SpO2',
  'Respiratory rate',
  'Steps and distance',
  'Body measurements',
  'Blood pressure',
  'Blood glucose',
  'Workouts',
  'Sleep',
]

const APP_STORE_URL = 'https://apps.apple.com/us/app/health-bridge-for-ai/id6786152806'
const DOCS_URL = 'https://github.com/fiddur/aurboda/blob/develop/docs/health-bridge.md'
const DEVICES_KEY = ['healthBridgeDevices']
const WATCH_INTERVAL_MS = 5000

interface ShownPairing {
  link: string
  expiresAt: Date
  before: DeviceSnapshot
}

function HostWarning({ serverUrl }: { serverUrl: string }) {
  const problem = pairingHostProblem(serverUrl)
  if (problem === 'loopback') {
    return (
      <p class="field-description warning">
        The iPhone would connect to <code>{new URL(serverUrl).host}</code>, which only this computer can
        reach. Open Aurboda by the address your iPhone can reach (for example its local network address) and
        create the code there.
      </p>
    )
  }
  if (problem === 'plain_http_name') {
    return (
      <p class="field-description warning">
        iOS only allows unencrypted <code>http://</code> to an IP address, a <code>.local</code> name or a
        single-word host name. Open Aurboda over HTTPS, or by its IP address, before pairing.
      </p>
    )
  }
  return null
}

function ShownCode({ pairing }: { pairing: ShownPairing }) {
  const { copied, copy } = useCopyLink(pairing.link)

  return (
    <div class="health-bridge-code">
      <QrCode text={pairing.link} label="Health Bridge pairing code" />
      <p class="field-description">
        Scan this with the iPhone's camera, or from the pairing screen in Health Bridge.
      </p>
      <div class="garmin-button-row">
        <a class="connect-button health-bridge-open" href={pairing.link}>
          Open in Health Bridge
        </a>
        <button type="button" class="connect-button" onClick={copy}>
          {copied ? 'Copied!' : 'Copy link'}
        </button>
      </div>
      <p class="field-description">Use this when you are reading this page on the iPhone itself.</p>
      <p class="field-description">Expires at {format(pairing.expiresAt, 'HH:mm')}. It works once.</p>
    </div>
  )
}

/** The invitation holds a single-use secret: it lives in this component's state and nowhere else. */
function PairSection() {
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [pairing, setPairing] = useState<ShownPairing | null>(null)
  const [expired, setExpired] = useState(false)
  const [paired, setPaired] = useState<HealthBridgeDevice | null>(null)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const serverUrl = pairingServerUrl(API_URL, window.location)

  const devicesQuery = useQuery({
    queryFn: listHealthBridgeDevices,
    queryKey: DEVICES_KEY,
    refetchInterval: pairing ? WATCH_INTERVAL_MS : false,
  })

  useEffect(() => {
    if (!pairing || !devicesQuery.data) return
    const device = newlyPairedDevice(pairing.before, devicesQuery.data)
    if (!device) return
    setPairing(null)
    setPaired(device)
    void queryClient.invalidateQueries({ queryKey: ['dataSourcesOverview'] })
  }, [pairing, devicesQuery.data, queryClient])

  useEffect(() => {
    if (!pairing) return
    const check = () => {
      if (Date.now() < pairing.expiresAt.getTime()) return
      setPairing(null)
      setExpired(true)
    }
    const timer = setTimeout(check, Math.max(0, pairing.expiresAt.getTime() - Date.now()))
    const onVisible = () => document.visibilityState === 'visible' && check()
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [pairing])

  const create = async (e: Event) => {
    e.preventDefault()
    setCreating(true)
    setError(null)
    setPairing(null)
    setPaired(null)
    setExpired(false)
    try {
      const devices = await queryClient.fetchQuery({
        queryFn: listHealthBridgeDevices,
        queryKey: DEVICES_KEY,
        staleTime: 0,
      })
      const result = await createHealthBridgePairing({
        device_name: name.trim() || undefined,
        server_url: serverUrl,
      })
      setPairing({
        before: deviceSnapshot(devices),
        expiresAt: new Date(result.expires_at),
        link: result.link,
      })
    } catch (err) {
      setError(apiErrorMessage(err, 'The pairing code could not be created'))
    } finally {
      setCreating(false)
    }
  }

  return (
    <section class="settings-section">
      <h2>Pair an iPhone</h2>
      <form onSubmit={create}>
        <div class="form-field">
          <label for="health-bridge-device-name">Name for this iPhone</label>
          <input
            id="health-bridge-device-name"
            type="text"
            maxLength={100}
            placeholder="iPhone"
            value={name}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
          />
        </div>
        <HostWarning serverUrl={serverUrl} />
        <button type="submit" class="connect-button" disabled={creating}>
          {creating
            ? 'Creating…'
            : pairing || expired
              ? 'Create another pairing code'
              : 'Create pairing code'}
        </button>
        <p class="field-description">
          The iPhone will connect to <code>{serverUrl}</code>.
        </p>
      </form>
      {error && <p class="field-description warning">{error}</p>}
      {pairing && <ShownCode pairing={pairing} />}
      {expired && !pairing && (
        <p class="field-description">This pairing code has expired. Create another to pair an iPhone.</p>
      )}
      {paired && <p class="connected-status">Paired: {paired.name}.</p>}
    </section>
  )
}

function PairedDevices({
  devices,
  loading,
}: {
  devices: HealthBridgeDevice[] | undefined
  loading: boolean
}) {
  const queryClient = useQueryClient()
  const revokeMut = useMutation({
    mutationFn: revokeHealthBridgeDevice,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: DEVICES_KEY })
      await queryClient.invalidateQueries({ queryKey: ['dataSourcesOverview'] })
    },
  })

  const onRemove = (device: HealthBridgeDevice) => {
    if (window.confirm(`Remove "${device.name}"? It stops syncing; the data it already sent stays.`)) {
      revokeMut.mutate(device.id)
    }
  }

  const now = new Date()
  return (
    <section class="settings-section">
      <h2>Paired iPhones</h2>
      {loading ? (
        <p class="loading">Loading…</p>
      ) : devices && devices.length > 0 ? (
        <ul class="calendars-list health-bridge-devices">
          {devices.map((device) => (
            <li key={device.id} class="calendar-item">
              <div class="calendar-info">
                <span class="calendar-name">{device.name}</span>
                <span class="calendar-url">
                  paired {new Date(device.paired_at).toLocaleDateString()} ·{' '}
                  {lastSeenText(device.last_used_at, now)}
                </span>
              </div>
              <button
                type="button"
                class="remove-calendar-button"
                disabled={revokeMut.isPending}
                onClick={() => onRemove(device)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p class="field-description">None yet.</p>
      )}
      {revokeMut.isError && (
        <p class="field-description warning">
          {apiErrorMessage(revokeMut.error, 'The iPhone could not be removed')}
        </p>
      )}
    </section>
  )
}

export function HealthBridgeSource() {
  const isLoggedIn = auth.value.token

  const devicesQuery = useQuery({
    enabled: !!isLoggedIn,
    queryFn: listHealthBridgeDevices,
    queryKey: DEVICES_KEY,
  })

  if (!isLoggedIn) return <LoginRequired />

  const status = devicesQuery.data ? pairedStatus(devicesQuery.data, new Date()) : null

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Apple Health (Health Bridge)</h1>
      </div>

      <div class="data-source-detail">
        <p class="source-description">
          Health Bridge is an iPhone app that reads Apple Health and sends it to this Aurboda server, so your
          iPhone and Apple Watch data keeps arriving without exporting it by hand. It is made by an
          independent developer, not by Aurboda, and it sends your data only to the server you pair it with.
        </p>

        <div class="links-row">
          <a href={APP_STORE_URL} target="_blank" rel="noopener noreferrer" class="external-link">
            Health Bridge for AI in the App Store
          </a>
          <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" class="doc-link">
            Health Bridge documentation
          </a>
          <a
            href={docsUrl('health-connect.md#plausibility-limits')}
            target="_blank"
            rel="noopener noreferrer"
            class="doc-link"
          >
            Plausibility limits
          </a>
        </div>

        <OverlapNote sourceId="health_bridge" />

        <DataTypesList types={DATA_TYPES} />

        {status && <StatusBanner connected={status.connected} label={status.label} />}

        <PairSection />

        <PairedDevices devices={devicesQuery.data} loading={devicesQuery.isLoading} />

        <StaleAlertField sourceId="health_bridge" />

        <section class="settings-section">
          <h2>Good to know</h2>
          <ul class="health-bridge-notes">
            <li>How much history is sent is chosen in the app: all of it, a year, 180 or 90 days.</li>
            <li>iOS decides when background sync runs; opening the app syncs at once.</li>
            <li>Data already imported from an Apple Health export is not doubled.</li>
            <li>Workouts, sleep and measurements you delete in Apple Health are removed here too.</li>
          </ul>
        </section>
      </div>
    </div>
  )
}
