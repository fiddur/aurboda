import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  type Call,
  cleanPath,
  createInMemoryProgram,
  kotlinPath,
  lexKotlin,
  matchOperations,
  readConsumerOperations,
  resolveCalls,
  scanConsumers,
  scanKotlinFile,
  scanWebProgram,
} from './endpoint-consumers.ts'

const PRELUDE = `
const API_URL = '/api'
declare const axios: {
  get(url: string, config?: object): Promise<unknown>
  post(url: string, body?: object, config?: object): Promise<unknown>
  patch(url: string, body?: object, config?: object): Promise<unknown>
  delete(url: string, config?: object): Promise<unknown>
  (config: object): Promise<unknown>
}
`

const scanWeb = (source: string) => {
  const program = createInMemoryProgram({ '/web/a.tsx': PRELUDE + source })
  return scanWebProgram(
    program,
    (f) => f === '/web/a.tsx',
    (f) => f,
  )
}

const callsOf = (calls: Call[]) => calls.map((c) => `${c.method} ${c.path}`).sort()

describe('the web scanner', () => {
  it('reads the method of an axios call and the path of its URL', () => {
    const { calls, problems } = scanWeb(`
      export const a = (id: string) => axios.get(\`\${API_URL}/notes/\${encodeURIComponent(id)}/revisions\`)
      export const b = () => axios.post(\`\${API_URL}/notes/tags/merge/\`, {})
      export const c = () => axios.get(API_URL + '/status')
    `)
    assert.deepEqual(problems, [])
    assert.deepEqual(callsOf(calls), ['GET /notes/{}/revisions', 'GET /status', 'POST /notes/tags/merge'])
  })

  it('reads a fetch call’s method from its init, GET when it names none', () => {
    const { calls, problems } = scanWeb(`
      export const a = () => fetch(\`\${API_URL}/food-items/1\`, { method: 'PATCH' })
      export const b = () => fetch(\`\${API_URL}/events/stream\`, { headers: {} })
      export const c = (clear: boolean) => {
        const init: RequestInit = clear ? { method: 'DELETE' } : { body: '', method: 'PUT' }
        return fetch(\`\${API_URL}/food-items/1/reference\`, init)
      }
    `)
    assert.deepEqual(problems, [])
    assert.deepEqual(callsOf(calls), [
      'DELETE /food-items/1/reference',
      'GET /events/stream',
      'PATCH /food-items/1',
      'PUT /food-items/1/reference',
    ])
  })

  it('follows a URL through a const, a URL-building helper and a sending helper', () => {
    const { calls, problems } = scanWeb(`
      const itemUrl = (id: string) => \`\${API_URL}/segments/\${id}\`
      export const get = (id: string) => axios.get(itemUrl(id))
      export const sub = (id: string) => axios.get(\`\${itemUrl(id)}/match\`)
      const send = (url: string, body: object) => axios.post(url, body)
      export const create = () => send(\`\${API_URL}/segments\`, {})
      export const scan = () => send(\`\${API_URL}/segments/suggested/scan\`, {})
      export const toggle = (on: boolean) => {
        const url = \`\${API_URL}/feed/timeline/1/like\`
        return on ? axios.post(url, {}) : axios.delete(url)
      }
    `)
    assert.deepEqual(problems, [])
    assert.deepEqual(callsOf(calls), [
      'DELETE /feed/timeline/1/like',
      'GET /segments/{}',
      'GET /segments/{}/match',
      'POST /feed/timeline/1/like',
      'POST /segments',
      'POST /segments/suggested/scan',
    ])
  })

  it('expands a substitution whose type is a union of literals, and cuts a query string', () => {
    const { calls, problems } = scanWeb(`
      export const react = (kind: 'boost' | 'like') => axios.post(\`\${API_URL}/feed/timeline/1/\${kind}\`)
      export const image = (id: string, edge?: number) =>
        axios.get(\`\${API_URL}/notes/1/attachments/\${id}\${edge ? \`?max_edge=\${edge}\` : ''}\`)
      const PATHS = { garmin: '/auth/garmin/oauth/complete', strava: '/auth/strava/complete' } as Record<string, string>
      export const complete = (p: string) => axios.post(\`\${API_URL}\${PATHS[p]}\`, {})
    `)
    assert.deepEqual(problems, [])
    assert.deepEqual(callsOf(calls), [
      'GET /notes/1/attachments/{}',
      'POST /auth/garmin/oauth/complete',
      'POST /auth/strava/complete',
      'POST /feed/timeline/1/boost',
      'POST /feed/timeline/1/like',
    ])
  })

  it('expands a type parameter bound to one literal', () => {
    const { calls, problems } = scanWeb(`
      export const status = <P extends 'dropbox'>(provider: P) => axios.get(\`\${API_URL}/sync/\${provider}/status\`)
    `)
    assert.deepEqual(problems, [])
    assert.deepEqual(callsOf(calls), ['GET /sync/dropbox/status'])
  })

  it('counts browser loads as GET and a beacon as POST', () => {
    const { calls, problems } = scanWeb(`
      export const Img = ({ u }: { u: string }) => <img src={\`\${API_URL}/u/\${u}/avatar.png\`} />
      export const es = () => new EventSource(\`\${API_URL}/events\`)
      export const beacon = () => navigator.sendBeacon(\`\${API_URL}/telemetry\`)
      export const cfg = () => axios({ method: 'put', url: \`\${API_URL}/settings\` })
    `)
    assert.deepEqual(problems, [])
    assert.deepEqual(callsOf(calls), [
      'GET /events',
      'GET /u/{}/avatar.png',
      'POST /telemetry',
      'PUT /settings',
    ])
  })

  it('reports a bare API_URL and a URL it can’t follow', () => {
    const { problems } = scanWeb(`
      declare const build: (base: string) => string
      export const a = build(API_URL)
      declare const send: (url: string) => void
      export const b = () => send(\`\${API_URL}/x\`)
      const u = \`\${API_URL}/x\`
      export const c = () => \`curl \${u}\`
    `)
    assert.deepEqual(
      problems.map((p) => p.message),
      [
        'API_URL is used other than as the start of a URL',
        "the URL is passed to send, which the scanner can't follow",
        'the URL is embedded in the middle of a longer string',
      ],
    )
  })
})

describe('matchOperations', () => {
  const keys = [
    'GET /metrics/{metric}',
    'GET /metrics/custom',
    'POST /sync/{recordType}',
    'POST /sync/oura',
    'GET /public/{username}/feed/{postId}/chart.png',
    'GET /public/tags/{tag}.atom',
  ]

  it('fills a parameter with a placeholder, and a placeholder fills only a parameter', () => {
    assert.deepEqual(matchOperations('GET', '/metrics/{}', keys), ['GET /metrics/{metric}'])
    assert.deepEqual(matchOperations('POST', '/metrics/{}', keys), [])
    assert.deepEqual(matchOperations('GET', '/public/{}/feed/{}/chart.png', keys), [
      'GET /public/{username}/feed/{postId}/chart.png',
    ])
    assert.deepEqual(matchOperations('GET', '/public/tags/{}.atom', keys), ['GET /public/tags/{tag}.atom'])
  })

  it('prefers a literal match over a literal value in a parameter', () => {
    assert.deepEqual(matchOperations('GET', '/metrics/custom', keys), ['GET /metrics/custom'])
    assert.deepEqual(matchOperations('GET', '/metrics/steps', keys), ['GET /metrics/{metric}'])
    assert.deepEqual(matchOperations('POST', '/sync/oura', keys), ['POST /sync/oura'])
    assert.deepEqual(matchOperations('POST', '/sync/StepsRecord', keys), ['POST /sync/{recordType}'])
  })

  it('cleans a path', () => {
    assert.equal(cleanPath('/a//b/?x=1'), '/a/b')
    assert.equal(cleanPath('/a/b{}?q'), '/a/b{}')
  })
})

describe('resolveCalls', () => {
  const keys = ['GET /a', 'GET /b/{id}']
  const scan = {
    calls: [
      { file: 'f.ts', line: 1, method: 'GET', path: '/a' },
      { file: 'f.ts', line: 2, method: 'GET', path: '/nope' },
    ],
    problems: [{ file: 'g.ts', line: 3, message: 'bare' }],
  }

  it('reports unmatched calls and problems', () => {
    assert.deepEqual(resolveCalls(scan, keys, []), {
      operations: ['GET /a'],
      problems: ['g.ts:3: bare', 'f.ts:2: GET /nope matches no operation in the spec'],
    })
  })

  it('settles problems by manual entries, and reports a stale or wrong entry', () => {
    const manual = [
      { file: 'g.ts', line: 3, operations: ['GET /b/{id}'], reason: 'r' },
      { file: 'f.ts', line: 2, operations: [], reason: 'r' },
      { file: 'h.ts', operations: ['GET /c'], reason: 'r' },
    ]
    assert.deepEqual(resolveCalls(scan, keys, manual), {
      operations: ['GET /a', 'GET /b/{id}'],
      problems: [
        'h.ts: the manual entry covers no unresolved call site; remove or move it',
        'h.ts: the manual entry names GET /c, which is not in the spec',
      ],
    })
  })
})

describe('the Kotlin scanner', () => {
  it('blanks comments and string contents, keeping offsets', () => {
    const text = 'val a = "x(\\"" // )\nval b = \'(\' + "${f("{")}"'
    const { masked, strings } = lexKotlin(text)
    assert.equal(masked.length, text.length)
    assert.equal(masked.includes('('), false)
    assert.deepEqual(
      strings.map((s) => s.content),
      ['x(\\"', '${f("{")}'],
    )
  })

  it('turns a template into a path', () => {
    assert.equal(
      kotlinPath('/notifications/$id/actions/${key.trim()}?limit=${n}'),
      '/notifications/{}/actions/{}',
    )
  })

  const scanKt = (file: string, text: string) => scanKotlinFile(file, text, file)

  it('reads the method from the call or helper the URL feeds, directly or through a val', () => {
    const { calls, problems } = scanKt(
      'NotificationApi.kt',
      `
suspend fun a() = httpClient.get("$apiUrl/sync/outbound") { header("x", "y") }
suspend fun b(): Thing = getJson<List<Thing>>(
    httpClient,
    "$apiUrl/challenges/participations/mine?x=1",
    token,
)
suspend fun c() {
    val url = "\${credentials.apiUrl}/sync/outbound/fail"
    Log.w(TAG, "POST $url")
    httpClient.post(url) { setBody(x) }
}
suspend fun d() = postChunkWithRetry(
    data = PostWrapper(ids),
    apiUrl = "$apiUrl/sync/deletions",
)
`,
    )
    assert.deepEqual(problems, [])
    assert.deepEqual(callsOf(calls), [
      'GET /challenges/participations/mine',
      'GET /sync/outbound',
      'POST /sync/deletions',
      'POST /sync/outbound/fail',
    ])
  })

  it('knows each file’s bases, and skips other hosts and strings that are not calls', () => {
    const auth = scanKt('AuthApi.kt', `fun a() = httpClient.post("\${serverUrl.trimEnd('/')}/api/login")`)
    assert.deepEqual(callsOf(auth.calls), ['POST /login'])
    const aw = scanKt('ActivityWatchSync.kt', 'fun a() = httpClient.get("$AW_URL/api/0/info")')
    assert.deepEqual(aw, { calls: [], problems: [] })
    const creds = scanKt(
      'CredentialsManager.kt',
      `val apiUrl: String get() = "\${serverUrl.trimEnd('/')}/api"`,
    )
    assert.deepEqual(creds, { calls: [], problems: [] })
  })

  it('reports an unknown base, an unknown call and an unsent val', () => {
    const { problems } = scanKt(
      'Other.kt',
      `
fun a() = httpClient.get("$serverUrl/x")
fun b() = mystery("$apiUrl/y")
fun c() { val u = "$apiUrl/z" }
`,
    )
    assert.deepEqual(
      problems.map((p) => `${p.line}: ${p.message}`),
      [
        '2: the URL base `$serverUrl` is unknown here: add it to ANDROID_BASES or ANDROID_NOT_CALLS',
        "3: the URL is passed to `mystery`, which the scanner doesn't know",
        '4: the URL is assigned to u, which no known call sends',
      ],
    )
  })
})

describe('the clients’ calls against the spec', () => {
  const { consumers, problems } = scanConsumers()

  it('resolves every call site in the web UI and the Android app', () => {
    assert.deepEqual(
      problems,
      [],
      `src/endpoint-consumers.ts could not resolve these client calls:\n  ${problems.join('\n  ')}\n` +
        'Make the call statically readable, teach the scanner its shape, or add a MANUAL_*_CALLS entry.',
    )
  })

  it('matches the committed endpoint-consumers.json', () => {
    assert.deepEqual(
      consumers,
      readConsumerOperations(),
      'packages/api-spec/endpoint-consumers.json is out of date: run `node src/endpoint-consumers-write.ts` ' +
        '(pnpm consumers:write) in packages/api-spec.',
    )
  })
})
