import type { AddressInfo } from 'node:net'

import { spawn, spawnSync } from 'node:child_process'
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

const hasCommand = (name: string): boolean => spawnSync('sh', ['-c', `command -v ${name}`]).status === 0

const RUNNER = fileURLToPath(new URL('./activitywatch-agent.py', import.meta.url))
const SHELL_RUNNER = fileURLToPath(new URL('./activitywatch-agent.sh', import.meta.url))
const FIXTURE = fileURLToPath(new URL('../../test/activitywatch_desktop.py', import.meta.url))
const KEY = 'aw-local-key_123'
const TOKEN = 'aurboda-token-456'
const DENIED = 'Local ActivityWatch access denied. Configure its local API key.'
const INVALID = 'Invalid local ActivityWatch API key. Supply a file containing only the key.'
const NOT_LOOPBACK = 'A local ActivityWatch key requires a loopback ActivityWatch URL.'

interface Recorded {
  authorization?: string
  userAgent?: string
  body: string
  path: string
}

interface FakeAw {
  buckets?: Record<string, { type: string }>
  denyPaths?: Record<string, number>
  key?: string
}

const listen = async (handler: (req: IncomingMessage, res: ServerResponse, body: string) => void) => {
  const requests: Recorded[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString()
      requests.push({
        authorization: req.headers.authorization,
        body,
        path: req.url ?? '',
        userAgent: req.headers['user-agent'],
      })
      handler(req, res, body)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { requests, server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(value))
}

interface AwEvent {
  data: Record<string, string>
  duration: number
  id: number
  timestamp: string
}

const recentEvents = (data: Record<string, string>): AwEvent[] => [
  { data, duration: 60, id: 1, timestamp: new Date(Date.now() - 30 * 60_000).toISOString() },
]

const eventsPath = /^\/api\/0\/buckets\/([^/?]+)\/events(?:\/(count|\d+))?(?:\?|$)/

const readEvents = (events: AwEvent[], url: URL, item: string | undefined): unknown => {
  if (item && item !== 'count') return events.find((e) => e.id === Number(item))
  const low = url.searchParams.has('start') ? Date.parse(url.searchParams.get('start') ?? '') : -Infinity
  const high = Date.parse(url.searchParams.get('end') ?? '')
  const clipped = events
    .map((e) => ({ e, end: Date.parse(e.timestamp) + e.duration * 1000, start: Date.parse(e.timestamp) }))
    .filter(({ end, start }) => end > low && start < high)
    .map(({ e, end, start }) => {
      const from = Math.max(low, start)
      return { ...e, duration: (Math.min(high, end) - from) / 1000, timestamp: new Date(from).toISOString() }
    })
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
  if (item === 'count') return clipped.length
  return clipped.slice(0, Number(url.searchParams.get('limit') ?? '1000'))
}

const fakeActivityWatch = ({
  buckets = {
    'aw-watcher-afk_box': { type: 'afkstatus' },
    'aw-watcher-window_box': { type: 'currentwindow' },
  },
  denyPaths = {},
  key,
}: FakeAw = {}) =>
  listen((req, res) => {
    const path = req.url ?? ''
    if (key && req.headers.authorization !== `Bearer ${key}`) {
      return json(res, 401, { message: 'unauthorized' })
    }
    const denied = Object.entries(denyPaths).find(([prefix]) => path.startsWith(prefix))
    if (denied) return json(res, denied[1], { message: 'denied' })
    if (path === '/api/0/buckets/') return json(res, 200, buckets)
    const match = eventsPath.exec(path)
    const events: Record<string, AwEvent[]> = {
      'aw-watcher-afk_box': recentEvents({ status: 'not-afk' }),
      'aw-watcher-window_box': recentEvents({ app: 'Editor', title: 'notes.txt' }),
    }
    const stored = match && events[decodeURIComponent(match[1])]
    if (!stored) return json(res, 404, {})
    return json(res, 200, readEvents(stored, new URL(path, 'http://aw'), match[2]))
  })

const fakeAurboda = () =>
  listen((req, res) => {
    if (req.method === 'POST' && req.url === '/sync/activitywatch') {
      return json(res, 200, { result: { status: 'success' }, success: true })
    }
    return json(res, 404, {})
  })

const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()))

describe.skipIf(!hasCommand('python3'))('activitywatch-agent.py', () => {
  let root: string
  let servers: Server[]

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aw-agent-'))
    servers = []
  })

  afterEach(async () => {
    await Promise.all(servers.map(close))
    rmSync(root, { force: true, recursive: true })
  })

  const keyFile = join('config', 'aw-api-key')
  const checkpoints = () => globSync(join(root, 'state', 'aw-aurboda', 'coverage-*.json'))

  const writeKey = (content: string) => {
    mkdirSync(join(root, 'config'), { recursive: true })
    writeFileSync(join(root, keyFile), content)
  }

  const start = async <T extends { server: Server }>(running: Promise<T>): Promise<T> => {
    const started = await running
    servers.push(started.server)
    return started
  }

  const runAgent = (awUrl: string, aurbodaUrl: string, extraEnv: Record<string, string> = {}) =>
    new Promise<{ status: number | null; stderr: string; stdout: string }>((resolve, reject) => {
      const child = spawn('python3', [RUNNER], {
        env: {
          AURBODA_TOKEN: TOKEN,
          AURBODA_URL: aurbodaUrl,
          AW_API_KEY_FILE: join(root, keyFile),
          AW_URL: awUrl,
          DEVICE_NAME: 'test box',
          HOME: join(root, 'home'),
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          XDG_STATE_HOME: join(root, 'state'),
          ...extraEnv,
        },
        timeout: 30_000,
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
      child.on('error', reject)
      child.on('close', (status) => resolve({ status, stderr, stdout }))
    })

  const expectUploaded = (upload: Recorded[]) => {
    expect(upload).toHaveLength(1)
    expect(upload[0].authorization).toBe(`Bearer ${TOKEN}`)
    expect(upload[0].userAgent).toBe('aurboda-activitywatch-agent')
    const body = JSON.parse(upload[0].body) as {
      device_name: string
      events: { app: string; title: string }[]
    }
    expect(body.device_name).toBe('test box')
    expect(body.events).toEqual([expect.objectContaining({ app: 'Editor', title: 'notes.txt' })])
  }

  test('sends a key with a trailing CRLF to every ActivityWatch read and the token only to Aurboda', async () => {
    writeKey(`${KEY}\r\n`)
    const aw = await start(fakeActivityWatch({ key: KEY }))
    const aurboda = await start(fakeAurboda())

    const result = await runAgent(aw.url, aurboda.url)

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(new Set(aw.requests.map((r) => r.path.split('?')[0]))).toEqual(
      new Set([
        '/api/0/buckets/',
        '/api/0/buckets/aw-watcher-window_box/events',
        '/api/0/buckets/aw-watcher-afk_box/events',
        '/api/0/buckets/aw-watcher-afk_box/events/1',
      ]),
    )
    expect(aw.requests.every((r) => r.authorization === `Bearer ${KEY}`)).toBe(true)
    expectUploaded(aurboda.requests)
    expect(checkpoints()).toHaveLength(1)
  })

  test('stops with access denied when the AFK read is refused', async () => {
    writeKey(`${KEY}\n`)
    const aw = await start(
      fakeActivityWatch({ denyPaths: { '/api/0/buckets/aw-watcher-afk_box/': 403 }, key: KEY }),
    )
    const aurboda = await start(fakeAurboda())

    const result = await runAgent(aw.url, aurboda.url)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(DENIED)
    expect(aurboda.requests).toHaveLength(0)
    expect(checkpoints()).toHaveLength(0)
  })

  test.each([
    ['an empty key file', ''],
    ['a key with a space in it', 'aw key\n'],
  ])('rejects %s before any request', async (_name, content) => {
    writeKey(content)
    const aw = await start(fakeActivityWatch({ key: KEY }))
    const aurboda = await start(fakeAurboda())

    const result = await runAgent(aw.url, aurboda.url)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(INVALID)
    expect(aw.requests).toHaveLength(0)
    expect(aurboda.requests).toHaveLength(0)
  })

  test('refuses to send a key to a non-loopback ActivityWatch URL', async () => {
    writeKey(KEY)
    const aurboda = await start(fakeAurboda())

    const result = await runAgent('http://example.invalid:5600', aurboda.url)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(NOT_LOOPBACK)
    expect(aurboda.requests).toHaveLength(0)
  })

  test('reads ActivityWatch directly even when a proxy is configured', async () => {
    const aw = await start(fakeActivityWatch({ buckets: {} }))
    const aurboda = await start(fakeAurboda())

    const result = await runAgent(aw.url, aurboda.url, {
      HTTP_PROXY: 'http://127.0.0.1:1',
      http_proxy: 'http://127.0.0.1:1',
    })

    expect(result.status).toBe(0)
    expect(result.stderr).toContain('No aw-watcher-window bucket found')
    expect(aw.requests).toHaveLength(1)
  })
})

const PRINT_SETTINGS =
  'import os\nprint(*(os.environ[k] for k in ("AURBODA_URL", "DEVICE_NAME", "AURBODA_TOKEN")), sep="|")'

describe.skipIf(!hasCommand('bash') || !hasCommand('python3'))('activitywatch-agent.sh', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aw-shell-'))
  })

  afterEach(() => {
    rmSync(root, { force: true, recursive: true })
  })

  const runShell = (env: Record<string, string>) =>
    spawnSync('bash', [], {
      encoding: 'utf8',
      env: { HOME: root, PATH: process.env.PATH ?? '/usr/bin:/bin', ...env },
      input: readFileSync(SHELL_RUNNER, 'utf8').replace('__AW_PYTHON_SOURCE__', PRINT_SETTINGS),
    })

  test('defaults the server to aurboda.net without a settings file', () => {
    const result = runShell({ AURBODA_TOKEN: TOKEN })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    const host = spawnSync('hostname', { encoding: 'utf8' }).stdout.trim()
    expect(result.stdout.trim()).toBe(`https://aurboda.net/api|${host}|${TOKEN}`)
  })

  test('asks for a token, not a settings file, when only the URL is set', () => {
    const result = runShell({ AURBODA_URL: 'https://example.invalid/api' })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('AURBODA_TOKEN is required')
    expect(result.stderr).not.toContain('explicit AURBODA_TOKEN')
    expect(result.stdout).toBe('')
  })
})

const runFixture = () =>
  new Promise<{ output: string; status: number | null }>((resolve, reject) => {
    const child = spawn('python3', ['-I', FIXTURE], { timeout: 900_000 })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.on('error', reject)
    child.on('close', (status) => resolve({ output, status }))
  })

describe.skipIf(!hasCommand('python3'))('desktop runner fixture', () => {
  test(
    'passes test/activitywatch_desktop.py for every runner it can start',
    { timeout: 900_000 },
    async () => {
      const result = await runFixture()

      expect(result.status, result.output).toBe(0)
    },
  )
})
