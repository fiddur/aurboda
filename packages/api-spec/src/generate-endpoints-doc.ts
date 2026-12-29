/**
 * Writes docs/api-endpoints.md: who calls each endpoint, what a forward-auth proxy must let through, and
 * which endpoints the web UI, the Android app and the MCP tools use.
 *
 * Run with: node src/generate-endpoints-doc.ts (in packages/api-spec)
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  type Audience,
  audienceOf,
  operationKey,
  operationsOf,
  PROXY_AUDIENCES,
  type ProxyAudience,
} from './endpoint-audience.ts'
import { MCP_TWINS } from './mcp-twins.ts'
import { operationNeed } from './operation-scopes.ts'
import { tokenScopeInfo, tokenScopes } from './token-scopes.ts'

export interface EndpointConsumers {
  android: readonly string[]
  web: readonly string[]
}

export interface FedifyPath {
  method: 'GET' | 'POST'
  path: string
  summary: string
}

export interface EndpointsDocInputs {
  consumers: EndpointConsumers
  fedifyPaths: readonly FedifyPath[]
  mcpTwins: Readonly<Record<string, readonly string[]>>
  openApiDocument: { paths?: Readonly<Record<string, unknown>> }
}

interface Endpoint {
  audience: Audience
  key: string
  method: string
  publicPath: string
  summary: string
}

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../..')

export const ENDPOINTS_DOC = path.join(repoRoot, 'docs/api-endpoints.md')
export const CONSUMERS_FILE = path.resolve(here, '../endpoint-consumers.json')
export const FEDERATION_SOURCE = path.join(repoRoot, 'apps/backend/src/services/activitypub/federation.ts')
export const PROXY_DIR = path.join(repoRoot, 'docs/proxy')
export const PROXY_SCRIPT = path.join(repoRoot, 'scripts/aurboda-proxy-files.sh')

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

const FEDIFY_DISPATCHERS: Readonly<Record<string, string>> = {
  Actor: 'An actor: a user, or the instance actor',
  Followers: "An actor's followers collection",
  Following: "An actor's following collection",
  NodeInfo: 'NodeInfo: which software and version this server runs',
  Outbox: "An actor's outbox: their public posts",
}

/**
 * The paths the Fedify federation object serves, read from the source of
 * `apps/backend/src/services/activitypub/federation.ts`. An actor alias given as a constant is resolved
 * through `resolveConstant`.
 */
export const fedifyPathsFromSource = (
  source: string,
  resolveConstant: (name: string) => string | undefined = () => undefined,
): FedifyPath[] => {
  const found: FedifyPath[] = []
  for (const match of source.matchAll(/\.set(\w+)Dispatcher\(\s*(?:([A-Z]\w*)\s*,\s*)?(['`])(\/[^'`]*)\3/g)) {
    const [, kind, objectClass, , dispatcherPath] = match
    const summary =
      kind === 'Object' ? `An ActivityPub object (${objectClass})` : (FEDIFY_DISPATCHERS[kind] ?? kind)
    found.push({ method: 'GET', path: dispatcherPath, summary })
    if (kind === 'Actor') {
      found.push({
        method: 'GET',
        path: '/.well-known/webfinger',
        summary: 'WebFinger: finds an actor from `@user@host`',
      })
    }
    if (kind === 'NodeInfo') {
      found.push({ method: 'GET', path: '/.well-known/nodeinfo', summary: 'NodeInfo discovery' })
    }
  }
  for (const match of source.matchAll(/\.setInboxListeners\(\s*'([^']+)'(?:\s*,\s*'([^']+)')?/g)) {
    found.push({ method: 'POST', path: match[1], summary: "An actor's inbox: activities from other servers" })
    if (match[2] !== undefined) {
      found.push({ method: 'POST', path: match[2], summary: 'The shared inbox' })
    }
  }
  for (const match of source.matchAll(/\.mapActorAlias\(\s*(?:'([^']+)'|([A-Za-z_$][\w$]*))/g)) {
    const alias = match[1] ?? resolveConstant(match[2])
    if (alias === undefined) throw new Error(`Cannot resolve the actor alias ${match[2]}`)
    found.push({ method: 'GET', path: alias, summary: 'The instance actor' })
  }
  const seen = new Set<string>()
  return found
    .filter((entry) => {
      const key = `${entry.method} ${entry.path}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => compare(a.path, b.path) || compare(a.method, b.method))
}

/** The Fedify paths of the backend, with constants resolved from the modules federation.ts imports them from. */
export const readFedifyPaths = (federationSource = FEDERATION_SOURCE): FedifyPath[] => {
  const source = fs.readFileSync(federationSource, 'utf8')
  const resolveConstant = (name: string): string | undefined => {
    const imported = new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*'(\\.[^']+)'`).exec(
      source,
    )
    if (imported === null) return undefined
    const module = fs.readFileSync(path.resolve(path.dirname(federationSource), imported[1]), 'utf8')
    return new RegExp(`export const ${name} = '([^']*)'`).exec(module)?.[1]
  }
  return fedifyPathsFromSource(source, resolveConstant)
}

export const readConsumers = (file = CONSUMERS_FILE): EndpointConsumers =>
  fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, 'utf8')) as EndpointConsumers)
    : { android: [], web: [] }

export const readEndpointsDocInputs = async (): Promise<EndpointsDocInputs> => {
  const { openApiDocument } = await import('./openapi-document.ts')
  return {
    consumers: readConsumers(),
    fedifyPaths: readFedifyPaths(),
    mcpTwins: MCP_TWINS,
    openApiDocument,
  }
}

const AUDIENCE_INFO: Readonly<Record<Audience, { breaks: string; title: string; who: string }>> = {
  admin: {
    breaks: '',
    title: 'Administration',
    who: "Admins, with an Aurboda bearer token: the server's own settings and users",
  },
  federation: {
    breaks:
      "Blocking it cuts this server off from the fediverse: followers on other servers can't see your posts, nobody elsewhere can find or follow you, and challenges shared with other Aurboda instances stop updating.",
    title: 'Federation',
    who: 'Other Aurboda and ActivityPub servers (Mastodon and the like)',
  },
  login: {
    breaks:
      "Blocking it leaves only clients that already hold a token: nobody can sign in to Aurboda itself (password, passkey, single sign-on, account recovery), MCP clients can't get an OAuth token, and connecting Dropbox, Garmin, Gravl, Oura, Strava, Wahoo or Withings, or signing in to a Byggvir recipe site, fails.",
    title: 'Sign-in',
    who: 'A client before it has a token, and the sign-in flows that pass through a browser',
  },
  public: {
    breaks:
      'Blocking it hides everything you share from anyone not signed in to your proxy: share pages, public profiles, blogs, Atom feeds, link previews and the pictures and charts in posts, which other servers fetch too, and the replies a connected comment server shows.',
    title: 'Public pages',
    who: 'Anonymous browsers, crawlers, feed readers and link previews',
  },
  token_url: {
    breaks:
      'Blocking it breaks the upload URLs that MCP clients upload files through, and downloading a data export.',
    title: 'Token URLs',
    who: 'A client opening a URL that carries its own secret, without an Authorization header',
  },
  user: {
    breaks: '',
    title: 'Signed-in clients',
    who: 'The web UI, the Android app and MCP clients, with an Aurboda bearer token',
  },
  webhook: {
    breaks:
      "Blocking it refuses the data Garmin, Oura, Strava, Wahoo and Withings push and OwnTracks' location updates, and what an app you connected publishes for you; the syncs that pull keep working.",
    title: 'Webhooks',
    who: 'Data providers and devices pushing data, and connected apps publishing with a token of their own',
  },
}

const AUDIENCE_ORDER: readonly Audience[] = [...PROXY_AUDIENCES, 'user', 'admin']

const publicPathOf = (specPath: string, siteRoot: boolean) => (siteRoot ? specPath : `/api${specPath}`)

const cell = (value: string): string => value.replaceAll('|', '\\|').replaceAll('\n', ' ')

const code = (value: string): string => `\`${value}\``

const charWidth = (char: string) => (/\p{Extended_Pictographic}/u.test(char) ? 2 : 1)
const width = (value: string) => [...value].reduce((sum, char) => sum + charWidth(char), 0)

/** A Markdown table laid out the way oxfmt lays it out, so the formatter leaves the file as it is. */
export const markdownTable = (header: readonly string[], rows: readonly (readonly string[])[]): string => {
  const all = [header, ...rows]
  const widths = header.map((_, col) => Math.max(3, ...all.map((row) => width(row[col]))))
  const line = (row: readonly string[]) =>
    `| ${row.map((value, col) => value + ' '.repeat(widths[col] - width(value))).join(' | ')} |`
  return [line(header), `| ${widths.map((w) => '-'.repeat(w)).join(' | ')} |`, ...rows.map(line)].join('\n')
}

const endpointsOf = (document: EndpointsDocInputs['openApiDocument']): Endpoint[] =>
  operationsOf(document.paths).map(({ method, operation, path: specPath, siteRoot }) => ({
    audience: audienceOf(specPath, method, operation),
    key: operationKey(method, specPath),
    method: method.toUpperCase(),
    publicPath: publicPathOf(specPath, siteRoot),
    summary: operation.summary ?? '',
  }))

const byPath = <T extends { method: string; publicPath: string }>(a: T, b: T) =>
  compare(a.publicPath, b.publicPath) || compare(a.method, b.method)

const endpointTable = (endpoints: readonly Endpoint[], withAudience = false): string =>
  endpoints.length === 0
    ? '_None recorded yet._'
    : markdownTable(
        withAudience ? ['Method', 'Path', 'Audience', 'Summary'] : ['Method', 'Path', 'Summary'],
        [...endpoints]
          .sort(byPath)
          .map((e) =>
            withAudience
              ? [e.method, code(e.publicPath), code(e.audience), cell(e.summary)]
              : [e.method, code(e.publicPath), cell(e.summary)],
          ),
      )

const REGEX_SPECIAL = /[.*+?^$()|[\]\\]/g

/**
 * An anchored regular expression matching any of the public paths, `{param}` matching one segment, with or without
 * a trailing slash: the backend routes both alike, and some clients are given the slashed form (GNU FM apps get
 * `/api/audioscrobbler/2.0/`).
 */
export const pathPattern = (
  publicPaths: readonly string[],
  rawAlternatives: readonly string[] = [],
): string => {
  const alternatives = [
    ...[...new Set(publicPaths)].sort().map((p) =>
      p
        .split(/(\{[^}]+\})/)
        .map((part) => (part.startsWith('{') ? '[^/]+' : part.replaceAll(REGEX_SPECIAL, '\\$&')))
        .join(''),
    ),
    ...rawAlternatives,
  ]
  return alternatives.length === 1 ? `^${alternatives[0]}/?$` : `^(?:${alternatives.join('|')})/?$`
}

const proxyEndpointsOf = (
  audience: ProxyAudience,
  endpoints: readonly Endpoint[],
  inputs: EndpointsDocInputs,
): { method: string; path: string }[] => [
  ...endpoints.filter((e) => e.audience === audience).map((e) => ({ method: e.method, path: e.publicPath })),
  ...(audience === 'federation' ? extraFedifyPaths(endpoints, inputs.fedifyPaths) : []),
]

/**
 * Paths outside the spec that a share page needs: the web app's static files, which hold no data, and any
 * other `/u/*` path, for which the backend serves the app's HTML shell.
 */
const PUBLIC_WEB_APP_PATTERNS = [
  '/assets/.+',
  '/index\\.html',
  '/[^/]+\\.(?:css|ico|js|png|svg|webmanifest)',
  '/u/.+',
]

const proxyPatternOf = (
  audience: ProxyAudience,
  endpoints: readonly Endpoint[],
  inputs: EndpointsDocInputs,
) =>
  pathPattern(
    proxyEndpointsOf(audience, endpoints, inputs).map((e) => e.path),
    audience === 'public' ? PUBLIC_WEB_APP_PATTERNS : [],
  )

const shapeOf = (method: string, publicPath: string) =>
  `${method} ${publicPath.replaceAll(/\{[^}]*\}/g, '{}')}`

const extraFedifyPaths = (endpoints: readonly Endpoint[], fedifyPaths: readonly FedifyPath[]) => {
  const documented = new Set(endpoints.map((e) => shapeOf(e.method, e.publicPath)))
  return fedifyPaths.filter((f) => !documented.has(shapeOf(f.method, f.path)))
}

const intro = (endpoints: readonly Endpoint[]): string[] => {
  const counts = AUDIENCE_ORDER.map((audience) => [
    code(audience),
    AUDIENCE_INFO[audience].who,
    String(endpoints.filter((e) => e.audience === audience).length),
  ])
  return [
    '# API endpoints',
    '',
    '<!-- Generated by packages/api-spec/src/generate-endpoints-doc.ts. Do not edit: run `node src/generate-endpoints-doc.ts` in packages/api-spec. -->',
    '',
    'Who calls each Aurboda endpoint, and what a reverse proxy in front of Aurboda has to let through. It is',
    'written for a self-hoster who puts Aurboda behind a forward-auth proxy (Authelia, Authentik,',
    'oauth2-proxy and the like, with Traefik or nginx); [Docker deployment](docker.md) covers the rest of the',
    'setup. The list is generated from the [OpenAPI spec](../packages/api-spec/src/openapi-document.ts), where',
    'every operation without a bearer token names its audience in `x-audience`.',
    '',
    markdownTable(['Audience', 'Who calls it', 'Operations'], counts),
    '',
    '## How URLs map',
    '',
    'A path in the spec is served at `https://<host>/api<path>`: `GET /status` is',
    '`https://<host>/api/status`. The exceptions are the site-root paths (OAuth, discovery, ActivityPub,',
    'MCP and the share pages), which the bundled nginx forwards unprefixed: `GET /u/{username}` is',
    '`https://<host>/u/{username}`. The tables below give the path as the proxy sees it.',
    '',
  ]
}

const proxySections = (endpoints: readonly Endpoint[], inputs: EndpointsDocInputs): string[] => [
  '## What a forward-auth proxy must let through',
  '',
  "A forward-auth proxy sends a request through its own login before passing it on. The requests below can't",
  'do that login: they come from anonymous visitors, from other servers, from data providers, or from a client',
  'that is still signing in. Let through each audience whose features you use; the',
  '[path patterns](#proxy-path-patterns) at the end match each one.',
  '',
  ...PROXY_AUDIENCES.flatMap((audience) => {
    const info = AUDIENCE_INFO[audience]
    const own = endpoints.filter((e) => e.audience === audience)
    const lines = [`### ${info.title} (${code(audience)})`, '', `${info.who}. ${info.breaks}`, '']
    if (audience === 'public') {
      lines.push(
        "The share pages are the web app's HTML shell, so a browser opening one also loads the app's static",
        'files (`/assets/*`, `/index.html`, `/config.js`, `/sw.js` and the icons at the site root), which hold no',
        'data. The backend also serves that shell for any other `/u/*` path. The `public` path pattern and proxy',
        'files include both. nginx serves the landing page (`/api/welcome-page`) at `/` and the information pages',
        '(`/api/info-pages/{page}`) at `/help`, `/changelog`, `/privacy` and `/terms`, which they leave out, so',
        'that opening the web app still goes through the proxy login.',
        '',
      )
    }
    lines.push(endpointTable(own), '')
    if (audience === 'federation') {
      const extra = extraFedifyPaths(endpoints, inputs.fedifyPaths)
      lines.push(
        'Federation also relies on the `public` endpoints: other servers fetch the pictures and charts of posts',
        'from them. The other way round, the `public` pattern for share pages (`/api/public/{username}/{slug}`)',
        'also matches `/api/public/{username}/challenges` and `/api/public/{username}/series`, so letting',
        '`public` through opens those two as well. They serve only public data.',
        '',
        'The ActivityPub library (Fedify) serves these too, at the site root, outside the OpenAPI spec:',
        '',
        extra.length === 0
          ? '_None found._'
          : markdownTable(
              ['Method', 'Path', 'Summary'],
              extra.map((f) => [f.method, code(f.path), cell(f.summary)]),
            ),
        '',
      )
    }
    return lines
  }),
]

const clientSection = (): string[] => [
  '## App and API clients',
  '',
  'Everything else needs an Aurboda bearer token (`Authorization: Bearer …`): the web UI, the Android app and',
  "MCP clients send one with every request. Neither the Android app's native calls nor MCP clients can do a",
  "proxy's own login, so a request that carries a bearer token has to reach Aurboda as it is. Aurboda checks",
  "the token itself. The web UI signs in to Aurboda too, so a proxy login in a browser comes on top of Aurboda's",
  'login, not instead of it.',
  '',
  'An MCP client that has no token yet first sends `POST /mcp` without one, and reads the `401` and its',
  '`WWW-Authenticate` header to find the sign-in. Behind a proxy that answers that request with its own',
  'login page, a client that does not fall back to `/.well-known/oauth-protected-resource/mcp` by itself',
  'cannot sign in; letting `POST /mcp` without a bearer token through to Aurboda avoids that, since Aurboda',
  'refuses it anyway.',
  '',
  '## Proxy configuration files',
  '',
  'The paths of each audience are also written as files a proxy loads directly, in',
  '[`docs/proxy/`](proxy/), generated together with this page:',
  '',
  `- [\`${OPEN_PATHS_FILE}\`](proxy/${OPEN_PATHS_FILE}): each audience's endpoints and its path pattern, as JSON.`,
  `- [\`${NGINX_FILE}\`](proxy/${NGINX_FILE}): an nginx \`map\` that sets \`$aurboda_audience\` to the audience`,
  '  of the request path, or to an empty string when the path needs a bearer token.',
  ...PROXY_AUDIENCES.map(
    (audience) =>
      `- [\`${traefikFile(audience)}\`](proxy/${traefikFile(audience)}): a Traefik router for the \`${audience}\` paths.`,
  ),
  '',
  'The paths change between Aurboda versions, so take the files from the version your server runs and fetch',
  'them again after each upgrade. [`scripts/aurboda-proxy-files.sh`](../scripts/aurboda-proxy-files.sh) does',
  'that: it reads the version from `/api/status`, downloads the matching files from GitHub, and sets the host',
  'and service name in the Traefik routers.',
  '',
  '```sh',
  'scripts/aurboda-proxy-files.sh https://health.example.com /etc/aurboda-proxy health.example.com aurboda',
  '```',
  '',
  "The script needs only `sh`, `curl` and `sed`, so it can be downloaded on its own. Traefik's file provider",
  'picks up the new files by itself; nginx needs `nginx -s reload`.',
  '',
  'These are examples, not a tested configuration: adapt the host names, the forward-auth address and the',
  'audiences you let through. Each one passes a request that carries a bearer token, or whose path belongs to',
  'an audience you let through, straight to Aurboda, and puts every other request through forward auth.',
  '',
  'Traefik, with the file provider watching a directory. Your own file holds the token router and the',
  'forward-auth router; copy the `traefik-<audience>.yml` of each audience you let through next to it.',
  '',
  '```yaml',
  'http:',
  '  routers:',
  '    aurboda-token:',
  '      rule: Host(`health.example.com`) && HeaderRegexp(`Authorization`, `^Bearer `)',
  '      service: aurboda',
  '      priority: 30',
  '    aurboda:',
  '      rule: Host(`health.example.com`)',
  '      service: aurboda',
  '      middlewares: [forward-auth]',
  '      priority: 10',
  '  services:',
  '    aurboda:',
  '      loadBalancer:',
  '        servers:',
  '          - url: http://aurboda:80',
  '  middlewares:',
  '    forward-auth:',
  '      forwardAuth:',
  '        address: http://authelia:9091/api/authz/forward-auth',
  '```',
  '',
  `The generated routers have priority ${TRAEFIK_PRIORITY}, between those two, and \`tls: {}\`; add`,
  '`entryPoints` or a `certResolver` there if your other routers use them.',
  '',
  'nginx:',
  '',
  '```nginx',
  '# In the http block',
  `include /etc/aurboda-proxy/${NGINX_FILE};`,
  '',
  'server {',
  '    location / {',
  '        auth_request /_forward_auth;',
  '        proxy_pass http://aurboda;',
  '    }',
  '',
  '    location = /_forward_auth {',
  '        internal;',
  '        # The audiences you let through',
  '        if ($aurboda_audience ~ "^(public|login|federation|webhook|token_url)$") {',
  '            return 200;',
  '        }',
  '        if ($http_authorization ~ "^Bearer ") {',
  '            return 200;',
  '        }',
  '        proxy_pass http://authelia:9091/api/authz/auth-request;',
  '        proxy_pass_request_body off;',
  '        proxy_set_header Content-Length "";',
  '        proxy_set_header X-Original-URI $request_uri;',
  '    }',
  '}',
  '```',
  '',
]

const consumerSections = (endpoints: readonly Endpoint[], inputs: EndpointsDocInputs): string[] => {
  const byKey = new Map(endpoints.map((e) => [e.key, e]))
  const lookup = (key: string): Endpoint => {
    const found = byKey.get(key)
    if (found !== undefined) return found
    const [method, ...rest] = key.split(' ')
    return { audience: 'user', key, method, publicPath: rest.join(' '), summary: '(not in the OpenAPI spec)' }
  }
  const tools = Object.keys(inputs.mcpTwins).sort()
  const mcpRows = tools.flatMap((tool) =>
    inputs.mcpTwins[tool].map((key) => {
      const e = lookup(key)
      return [code(tool), e.method, code(e.publicPath), cell(e.summary)]
    }),
  )
  return [
    '## By consumer',
    '',
    'Which endpoints each client calls, found in its source.',
    '',
    '### Web UI',
    '',
    endpointTable(inputs.consumers.web.map(lookup), true),
    '',
    '### Android app (native)',
    '',
    "The app's own calls. The app also embeds web pages (`EmbeddedWebScreen`), so it needs the web UI's",
    'endpoints too.',
    '',
    endpointTable(inputs.consumers.android.map(lookup), true),
    '',
    '### MCP',
    '',
    'Each MCP tool and its REST twin, the endpoint that does the same. MCP clients call `POST /mcp` with a',
    'bearer token, so a proxy sees only that path.',
    '',
    mcpRows.length === 0
      ? '_None recorded yet._'
      : markdownTable(['Tool', 'Method', 'Path', 'Summary'], mcpRows),
    '',
  ]
}

const toolsByOperation = (twins: EndpointsDocInputs['mcpTwins']): ReadonlyMap<string, string[]> => {
  const tools = new Map<string, string[]>()
  for (const tool of Object.keys(twins).sort()) {
    for (const key of twins[tool]) tools.set(key, [...(tools.get(key) ?? []), tool])
  }
  return tools
}

const scopeSection = (endpoints: readonly Endpoint[], { mcpTwins }: EndpointsDocInputs): string[] => {
  const tools = toolsByOperation(mcpTwins)
  const signedIn = endpoints.filter(({ audience }) => audience === 'user' || audience === 'admin')
  const needOf = ({ key }: Endpoint) => {
    const [method, template] = key.split(' ')
    return operationNeed(method, template)
  }
  return [
    '## Scopes of API tokens',
    '',
    'What each scope of an [API token](mcp-server.md#bearer-token-for-claude-desktop--api-clients) opens, on the',
    'REST API and as MCP tools. A token without scopes opens all of it. `write:sources` opens the upload of',
    'ActivityWatch too. An endpoint in no list needs a',
    '[signed-in session](mcp-server.md#what-needs-a-signed-in-session), or takes no bearer token.',
    '',
    'Every scope but those of a data source opens `/mcp`, which then has the tools of that scope. A tool with',
    'several endpoints needs the scopes of all of them, and one whose endpoint takes no token needs `read`.',
    '',
    ...tokenScopes.flatMap((scope) => {
      const rows = signedIn
        .filter((e) => needOf(e) === scope)
        .sort(byPath)
        .map((e) => [
          e.method,
          code(e.publicPath),
          (tools.get(e.key) ?? []).map(code).join(', '),
          cell(e.summary),
        ])
      if (rows.length === 0) return []
      return [
        `### ${tokenScopeInfo[scope].label} (\`${scope}\`)`,
        '',
        ...(scope === 'account' ? ['Everything above, and these:', ''] : []),
        markdownTable(['Method', 'Path', 'MCP tools', 'Summary'], rows),
        '',
      ]
    }),
  ]
}

const patternSection = (endpoints: readonly Endpoint[], inputs: EndpointsDocInputs): string[] => [
  '## Proxy path patterns',
  '',
  'One anchored regular expression per audience, matching the paths above as the proxy sees them (without',
  'the query string); `[^/]+` stands for a path parameter.',
  '',
  ...PROXY_AUDIENCES.flatMap((audience) => [
    `### ${code(audience)}`,
    '',
    '```text',
    proxyPatternOf(audience, endpoints, inputs),
    '```',
    '',
  ]),
]

const OPEN_PATHS_FILE = 'open-paths.json'
const NGINX_FILE = 'nginx-audiences.conf'
const TRAEFIK_PRIORITY = 20
export const TRAEFIK_PLACEHOLDER_HOST = 'aurboda.example.com'
export const TRAEFIK_PLACEHOLDER_SERVICE = 'aurboda'
const traefikFile = (audience: ProxyAudience) => `traefik-${audience}.yml`

const GENERATED_NOTE = [
  'Generated by packages/api-spec/src/generate-endpoints-doc.ts from the OpenAPI spec; do not edit.',
  'Fetch the copy for the Aurboda version you run with scripts/aurboda-proxy-files.sh (docs/api-endpoints.md).',
]

const nginxConf = (patterns: readonly { audience: ProxyAudience; pattern: string }[]): string =>
  [
    ...GENERATED_NOTE.map((line) => `# ${line}`),
    '#',
    '# Include it in the http block. $aurboda_audience is the audience of the request path (without the query',
    '# string), or empty when the path needs an Aurboda bearer token. $request_uri is the original request',
    '# in an auth_request subrequest too, so the variable can be used there.',
    '',
    'map $request_uri $aurboda_path {',
    '    "~^(?<aurboda_path_only>[^?]*)" $aurboda_path_only;',
    '}',
    '',
    'map $aurboda_path $aurboda_audience {',
    '    default "";',
    ...patterns.map(({ audience, pattern }) => `    "~${pattern}" ${audience};`),
    '}',
    '',
  ].join('\n')

const traefikConf = (audience: ProxyAudience, pattern: string): string =>
  [
    ...GENERATED_NOTE.map((line) => `# ${line}`),
    '',
    'http:',
    '  routers:',
    `    aurboda-${audience.replaceAll('_', '-')}:`,
    `      rule: 'Host(\`${TRAEFIK_PLACEHOLDER_HOST}\`) && PathRegexp(\`${pattern}\`)'`,
    `      service: ${TRAEFIK_PLACEHOLDER_SERVICE}`,
    `      priority: ${TRAEFIK_PRIORITY}`,
    '      tls: {}',
    '',
  ].join('\n')

/** The files of docs/proxy/, by file name: what a proxy loads to let each audience through. */
export const renderProxyFiles = (inputs: EndpointsDocInputs): Record<string, string> => {
  const endpoints = endpointsOf(inputs.openApiDocument)
  const audiences = PROXY_AUDIENCES.map((audience) => {
    const own = proxyEndpointsOf(audience, endpoints, inputs)
    return {
      audience,
      endpoints: [...new Set(own.map((e) => `${e.method} ${e.path}`))].sort(compare),
      pattern: proxyPatternOf(audience, endpoints, inputs),
    }
  })
  const openPaths = Object.fromEntries(
    audiences.map(({ audience, endpoints: list, pattern }) => [audience, { endpoints: list, pattern }]),
  )
  return {
    [NGINX_FILE]: nginxConf(audiences),
    [OPEN_PATHS_FILE]: `${JSON.stringify(openPaths, null, 2)}\n`,
    ...Object.fromEntries(
      audiences.map(({ audience, pattern }) => [traefikFile(audience), traefikConf(audience, pattern)]),
    ),
  }
}

export const renderEndpointsDoc = (inputs: EndpointsDocInputs): string => {
  const endpoints = endpointsOf(inputs.openApiDocument)
  const lines = [
    ...intro(endpoints),
    ...proxySections(endpoints, inputs),
    ...clientSection(),
    ...consumerSections(endpoints, inputs),
    ...scopeSection(endpoints, inputs),
    ...patternSection(endpoints, inputs),
  ]
  return `${lines.join('\n').trimEnd()}\n`
}

const writeIfChanged = (file: string, content: string) => {
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  if (current === content) return
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  console.info(`Updated ${path.relative(repoRoot, file)}`)
}

const main = async () => {
  const inputs = await readEndpointsDocInputs()
  writeIfChanged(ENDPOINTS_DOC, renderEndpointsDoc(inputs))
  const proxyFiles = renderProxyFiles(inputs)
  for (const [name, content] of Object.entries(proxyFiles)) {
    writeIfChanged(path.join(PROXY_DIR, name), content)
  }
  for (const name of fs.readdirSync(PROXY_DIR)) {
    if (!(name in proxyFiles)) {
      fs.rmSync(path.join(PROXY_DIR, name))
      console.info(`Removed ${path.relative(repoRoot, path.join(PROXY_DIR, name))}`)
    }
  }
}

if (import.meta.main) await main()
