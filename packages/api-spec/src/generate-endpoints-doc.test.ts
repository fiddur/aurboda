import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, it } from 'node:test'

import {
  ENDPOINTS_DOC,
  type EndpointsDocInputs,
  fedifyPathsFromSource,
  markdownTable,
  pathPattern,
  PROXY_DIR,
  PROXY_SCRIPT,
  readEndpointsDocInputs,
  readFedifyPaths,
  renderEndpointsDoc,
  renderProxyFiles,
} from './generate-endpoints-doc.ts'

const bearer = [{ bearerAuth: [] }]
const siteRoot = [{ url: 'https://aurboda.net' }]

const tiny: EndpointsDocInputs = {
  consumers: { android: ['GET /activities'], web: ['GET /activities', 'GET /public/{username}/posts'] },
  fedifyPaths: [
    { method: 'GET', path: '/users/{identifier}', summary: 'An actor' },
    { method: 'POST', path: '/inbox', summary: 'The shared inbox' },
  ],
  mcpTwins: { query_activities: ['GET /activities'] },
  openApiDocument: {
    paths: {
      '/activities': { get: { security: bearer, summary: 'List activities' } },
      '/admin/users': { get: { security: bearer, summary: 'List users' } },
      '/public/{username}/images/{id}.webp': { get: { summary: 'Get a | picture', 'x-audience': 'public' } },
      '/public/{username}/posts': { get: { summary: 'List posts', 'x-audience': 'public' } },
      '/status': { get: { summary: 'Server status', 'x-audience': 'login' } },
      '/users/{username}': {
        get: { summary: 'Get an actor', 'x-audience': 'federation' },
        servers: siteRoot,
      },
    },
  },
}

const sectionOf = (doc: string, heading: string): string => {
  const start = doc.indexOf(`${heading}\n`)
  assert.notEqual(start, -1, `no section ${heading}`)
  const level = heading.split(' ')[0]
  const rest = doc.slice(start + heading.length)
  const next = rest.search(new RegExp(`\\n#{1,${level.length}} `))
  return next === -1 ? rest : rest.slice(0, next)
}

describe('renderEndpointsDoc', () => {
  const doc = renderEndpointsDoc(tiny)

  it('serves a path under /api unless it is at the site root', () => {
    assert.match(doc, /\| GET {4}\| `\/api\/status` +\| Server status +\|/)
    assert.match(doc, /\| GET {4}\| `\/users\/\{username\}` +\| Get an actor +\|/)
  })

  it('lists an operation in its audience section only', () => {
    const login = sectionOf(doc, '### Sign-in (`login`)')
    assert.match(login, /`\/api\/status`/)
    assert.doesNotMatch(login, /`\/api\/public/)
    const proxy = sectionOf(doc, '## What a forward-auth proxy must let through')
    assert.doesNotMatch(proxy, /`\/api\/activities`|`\/api\/admin\/users`/)
  })

  it('lists an operation under the scope a token needs for it, with its MCP tools', () => {
    const scopes = sectionOf(doc, '## Scopes of API tokens')
    assert.match(
      sectionOf(doc, '### Read all your data (`read`)'),
      /\| GET +\| `\/api\/activities` +\| `query_activities` +\| List activities +\|/,
    )
    assert.match(sectionOf(doc, '### Run this server (`admin`)'), /`\/api\/admin\/users`/)
    assert.doesNotMatch(scopes, /`\/api\/status`|`\/api\/public|write:food/)
  })

  it('counts each audience, the derived ones included', () => {
    assert.match(doc, /\| `public` +\| .* \| 2 +\|/)
    assert.match(doc, /\| `user` +\| .* \| 1 +\|/)
    assert.match(doc, /\| `admin` +\| .* \| 1 +\|/)
  })

  it('escapes a pipe in a summary', () => {
    assert.match(doc, /Get a \\\| picture/)
  })

  it('lists the Fedify paths the spec does not document under federation', () => {
    const federation = sectionOf(doc, '### Federation (`federation`)')
    assert.match(federation, /\| POST {3}\| `\/inbox` +\| The shared inbox \|/)
    assert.doesNotMatch(federation, /`\/users\/\{identifier\}`/)
  })

  it('lists the consumers and the MCP twins', () => {
    assert.match(sectionOf(doc, '### Web UI'), /`\/api\/public\/\{username\}\/posts` \| `public`/)
    assert.match(sectionOf(doc, '### Android app (native)'), /`\/api\/activities` +\| `user` /)
    assert.match(
      sectionOf(doc, '### MCP'),
      /\| `query_activities` \| GET +\| `\/api\/activities` \| List activities \|/,
    )
  })

  it('says when a consumer has no data yet', () => {
    const empty = renderEndpointsDoc({ ...tiny, consumers: { android: [], web: [] }, mcpTwins: {} })
    assert.match(sectionOf(empty, '### Web UI'), /_None recorded yet\._/)
    assert.match(sectionOf(empty, '### MCP'), /_None recorded yet\._/)
  })

  it('gives each proxy audience an anchored pattern', () => {
    assert.match(
      sectionOf(doc, '### `public`'),
      /\^\(\?:\/api\/public\/\[\^\/\]\+\/images\/\[\^\/\]\+\\\.webp\|\/api\/public\/\[\^\/\]\+\/posts\|\/assets\/\.\+\|.*\|\/u\/\.\+\)\/\?\$/,
    )
    assert.match(sectionOf(doc, '### `federation`'), /\^\(\?:\/inbox\|\/users\/\[\^\/\]\+\)\/\?\$/)
  })

  it('refuses an operation without bearer security or an x-audience', () => {
    assert.throws(
      () => renderEndpointsDoc({ ...tiny, openApiDocument: { paths: { '/x': { get: { summary: 'X' } } } } }),
      /GET \/x has no bearerAuth security and no x-audience/,
    )
  })
})

describe('pathPattern', () => {
  it('turns parameters into one segment, escapes the rest and anchors it', () => {
    assert.equal(pathPattern(['/api/a/{id}.png']), '^/api/a/[^/]+\\.png/?$')
    const pattern = new RegExp(pathPattern(['/api/a/{id}.png', '/u/{username}']))
    assert.ok(pattern.test('/api/a/123.png'))
    assert.ok(pattern.test('/u/alice'))
    assert.ok(!pattern.test('/api/a/1/2.png'))
    assert.ok(!pattern.test('/api/a/123xpng'))
    assert.ok(!pattern.test('/u/alice/posts'))
  })

  it('matches a path with a trailing slash too', () => {
    const pattern = new RegExp(pathPattern(['/api/audioscrobbler/2.0', '/api/ownTracks']))
    assert.ok(pattern.test('/api/audioscrobbler/2.0/'))
    assert.ok(pattern.test('/api/ownTracks'))
    assert.ok(!pattern.test('/api/audioscrobbler/2.0//'))
  })
})

describe('markdownTable', () => {
  it('pads each column to its widest cell', () => {
    assert.equal(
      markdownTable(['A', 'Bee'], [['xxxx', 'y']]),
      '| A    | Bee |\n| ---- | --- |\n| xxxx | y   |',
    )
  })
})

describe('fedifyPathsFromSource', () => {
  it('reads dispatchers, inbox listeners and actor aliases', () => {
    const source = `
      federation.setNodeInfoDispatcher('/nodeinfo/2.1', async () => ({}))
      federation
        .setActorDispatcher('/users/{identifier}', async () => null)
        .mapActorAlias(INSTANCE_ACTOR_PATH, 'instance')
        .setKeyPairsDispatcher(async () => [])
      federation.setInboxListeners('/users/{identifier}/inbox', '/inbox')
      federation.setObjectDispatcher(
        Note,
        '/users/{identifier}/feed/{postId}',
        async () => null,
      )
    `
    const paths = fedifyPathsFromSource(source, (name) =>
      name === 'INSTANCE_ACTOR_PATH' ? '/actor' : undefined,
    )
    assert.deepEqual(
      paths.map((p) => `${p.method} ${p.path}`),
      [
        'GET /.well-known/nodeinfo',
        'GET /.well-known/webfinger',
        'GET /actor',
        'POST /inbox',
        'GET /nodeinfo/2.1',
        'GET /users/{identifier}',
        'GET /users/{identifier}/feed/{postId}',
        'POST /users/{identifier}/inbox',
      ],
    )
  })

  it('refuses an actor alias it cannot resolve', () => {
    assert.throws(
      () => fedifyPathsFromSource('.mapActorAlias(SOMEWHERE, x)'),
      /Cannot resolve the actor alias SOMEWHERE/,
    )
  })

  it('finds the inbox and the actor in the backend', () => {
    const keys = readFedifyPaths().map((p) => `${p.method} ${p.path}`)
    for (const key of [
      'GET /users/{identifier}',
      'POST /users/{identifier}/inbox',
      'POST /inbox',
      'GET /actor',
    ]) {
      assert.ok(keys.includes(key), `${key} not found in federation.ts: ${keys.join(', ')}`)
    }
  })
})

describe('renderProxyFiles', () => {
  const files = renderProxyFiles(tiny)
  const openPaths = JSON.parse(files['open-paths.json']) as Record<
    string,
    { endpoints: string[]; pattern: string }
  >

  it('writes the JSON, the nginx map and one Traefik router per audience', () => {
    assert.deepEqual(Object.keys(files).sort(), [
      'nginx-audiences.conf',
      'open-paths.json',
      'traefik-federation.yml',
      'traefik-login.yml',
      'traefik-public.yml',
      'traefik-token_url.yml',
      'traefik-webhook.yml',
    ])
  })

  it('lists each audience with its endpoints as the proxy sees them', () => {
    assert.deepEqual(openPaths.login, { endpoints: ['GET /api/status'], pattern: '^/api/status/?$' })
    assert.deepEqual(openPaths.federation.endpoints, ['GET /users/{username}', 'POST /inbox'])
  })

  it("lets a share page's web app files through with the public paths, but not the app's start page", () => {
    const pattern = new RegExp(openPaths.public.pattern)
    for (const open of ['/api/public/alice/posts', '/u/alice/some/page', '/assets/index-abc.js', '/sw.js']) {
      assert.match(open, pattern)
    }
    for (const closed of ['/', '/api/activities', '/dashboard', '/assets', '/api/status']) {
      assert.doesNotMatch(closed, pattern)
    }
  })

  it('maps each audience pattern to its name for nginx', () => {
    assert.ok(files['nginx-audiences.conf'].includes('    "~^/api/status/?$" login;\n'))
    assert.ok(files['nginx-audiences.conf'].includes('    default "";\n'))
  })

  it('gives each Traefik router the placeholders the fetch script replaces', () => {
    assert.ok(
      files['traefik-login.yml'].includes(
        "rule: 'Host(`aurboda.example.com`) && PathRegexp(`^/api/status/?$`)'",
      ),
    )
    assert.ok(files['traefik-login.yml'].includes('\n      service: aurboda\n'))
  })
})

describe('docs/proxy', () => {
  it('is up to date', async () => {
    const expected = renderProxyFiles(await readEndpointsDocInputs())
    const message =
      'docs/proxy/ is out of date. Run `node src/generate-endpoints-doc.ts` in packages/api-spec.'
    assert.deepEqual(fs.readdirSync(PROXY_DIR).sort(), Object.keys(expected).sort(), message)
    for (const [name, content] of Object.entries(expected)) {
      assert.ok(fs.readFileSync(path.join(PROXY_DIR, name), 'utf8') === content, `${name}: ${message}`)
    }
  })

  it('is what scripts/aurboda-proxy-files.sh fetches', async () => {
    const script = fs.readFileSync(PROXY_SCRIPT, 'utf8')
    const files = /^files="([^"]*)"$/m.exec(script)?.[1].split(' ') ?? []
    assert.deepEqual(files.sort(), Object.keys(renderProxyFiles(await readEndpointsDocInputs())).sort())
  })
})

describe('docs/api-endpoints.md', () => {
  it('is up to date', async () => {
    const expected = renderEndpointsDoc(await readEndpointsDocInputs())
    const actual = fs.existsSync(ENDPOINTS_DOC) ? fs.readFileSync(ENDPOINTS_DOC, 'utf8') : ''
    assert.ok(
      actual === expected,
      'docs/api-endpoints.md is out of date. Run `node src/generate-endpoints-doc.ts` in packages/api-spec.',
    )
  })
})
