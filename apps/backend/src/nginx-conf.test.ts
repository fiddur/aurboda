import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

const conf = readFileSync(new URL('../../../nginx.conf', import.meta.url), 'utf-8').replaceAll(
  /^\s*#.*$/gm,
  '',
)

const LOCATION = /^\s*location\s+([^{]+?)\s*\{([^}]*)\}/gm
const locations = [...conf.matchAll(LOCATION)].map(([, name, body]) => ({ body, name }))
const outsideLocations = conf.replaceAll(LOCATION, '')

const REFERRER_POLICY = 'add_header Referrer-Policy "same-origin" always;'
const NOSNIFF = 'add_header X-Content-Type-Options "nosniff" always;'
const FRAME_ANCESTORS = `add_header Content-Security-Policy "frame-ancestors 'self'" always;`
const FRAME_OPTIONS = 'add_header X-Frame-Options "SAMEORIGIN" always;'
const SERVER_HEADERS = [REFERRER_POLICY, NOSNIFF, FRAME_ANCESTORS, FRAME_OPTIONS]
const FULL_POLICY = /add_header Content-Security-Policy "default-src [^"]*" always;/g
const PAGE_LOCATIONS = [
  '/apispec',
  '/u/',
  '= /blog',
  '= /',
  '~ ^/(help|changelog|privacy|terms)$',
  '= /index.html',
]

describe('nginx.conf', () => {
  test('is read whole: every location is matched and none holds a nested block', () => {
    expect(locations.length).toBeGreaterThan(0)
    expect(locations).toHaveLength(conf.match(/^\s*location\s/gm)?.length ?? 0)
    expect(locations.filter(({ body }) => body.includes('{'))).toEqual([])
  })

  test('the server level sends the headers every response needs', () => {
    for (const header of SERVER_HEADERS) expect(outsideLocations).toContain(header)
  })

  test('drops the backend copy of nosniff, so a proxied response carries it once', () => {
    expect(outsideLocations).toContain('proxy_hide_header X-Content-Type-Options;')
    const overriding = locations.filter(
      ({ body }) =>
        body.includes('proxy_hide_header') && !body.includes('proxy_hide_header X-Content-Type-Options;'),
    )
    expect(overriding.map(({ name }) => name)).toEqual([])
  })

  test('the access log leaves out query strings and referers', () => {
    const [, format = ''] = outsideLocations.match(/^log_format no_query ([^;]+);/m) ?? []
    expect(format).toContain('$request_method $request_path $server_protocol')
    expect(format).not.toMatch(/\$(request(?!_method|_path)|args|arg_|query_string|is_args|http_referer)/)
    expect(outsideLocations).toContain(
      'map $request_uri $request_path {\n    "~^(?<path_only>[^?]*)" $path_only;\n}',
    )
    expect(conf.match(/log_format/g)).toHaveLength(1)
    expect(conf.match(/access_log[^;]*;/g)).toEqual([
      'access_log /var/log/nginx/access.log no_query;',
      ...Array(3).fill('access_log off;'),
    ])
    expect(outsideLocations).toMatch(/^    access_log \/var\/log\/nginx\/access\.log no_query;/m)
  })

  const withOwnHeaders = locations.filter(({ body }) => body.includes('add_header'))
  test.each(withOwnHeaders)('location $name repeats the server headers it does not inherit', ({ body }) => {
    for (const header of SERVER_HEADERS) expect(body).toContain(header)
  })

  test('the token endpoints of connected apps reach the backend as `/token` does, and nothing else of /oauth', () => {
    const bodyOf = (path: string) => locations.find(({ name }) => name === `= ${path}`)?.body
    for (const path of ['/oauth/token', '/oauth/revoke']) {
      expect(bodyOf(path)).toBe(bodyOf('/token')?.replace('http://backend/token;', `http://backend${path};`))
    }
    expect(locations.filter(({ name }) => name.includes('oauth/')).map(({ name }) => name)).toEqual([
      '= /oauth/token',
      '= /oauth/revoke',
    ])
  })

  test('the list of files kept for use without a connection is checked each time, as the service worker is', () => {
    const bodyOf = (path: string) => locations.find(({ name }) => name === `= ${path}`)?.body
    expect(bodyOf('/offline-files.json')).toContain('add_header Cache-Control "no-cache";')
    expect(bodyOf('/offline-files.json')).toBe(bodyOf('/sw.js'))
  })

  test('the web app manifest has its own type, and never falls back to the page', () => {
    const manifest = locations.find(({ name }) => name === '= /manifest.webmanifest')
    expect(manifest?.body.trim()).toBe('default_type application/manifest+json;')
  })

  test('exactly the page locations send the full policy, enforced and the same everywhere', () => {
    const withFullPolicy = locations.filter(({ body }) => body.match(FULL_POLICY)?.length === 1)
    expect(withFullPolicy.map(({ name }) => name)).toEqual(PAGE_LOCATIONS)
    expect(conf.match(FULL_POLICY)).toHaveLength(PAGE_LOCATIONS.length)
    expect(new Set(conf.match(FULL_POLICY)).size).toBe(1)
    expect(conf).not.toContain('Report-Only')
  })

  test('the policy allows compiling WebAssembly, but no JavaScript eval and no inline script', () => {
    const [policy = ''] = conf.match(FULL_POLICY) ?? []
    expect(policy).toContain("; script-src 'self' 'wasm-unsafe-eval'; ")
  })
})

describe('CSP_REPORT_ONLY in entrypoint.sh', () => {
  const entrypoint = readFileSync(new URL('../../../entrypoint.sh', import.meta.url), 'utf-8')
  const CONF_PATH = '/etc/nginx/http.d/default.conf'
  const step = entrypoint.match(/^if \[ "\$CSP_REPORT_ONLY" .*?^fi$/ms)?.[0] ?? ''

  const confAfterStep = (value?: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'nginx-conf-'))
    const file = join(dir, 'default.conf')
    try {
      writeFileSync(file, conf)
      execFileSync('sh', ['-ec', step.replaceAll(CONF_PATH, file)], {
        env: { PATH: process.env.PATH, ...(value !== undefined && { CSP_REPORT_ONLY: value }) },
      })
      return readFileSync(file, 'utf-8')
    } finally {
      rmSync(dir, { recursive: true })
    }
  }

  test('rewrites the config before nginx starts', () => {
    expect(step).toContain(CONF_PATH)
    expect(entrypoint.indexOf(step)).toBeLessThan(entrypoint.indexOf('\nnginx '))
  })

  test('`true` makes the full policy report-only and changes nothing else', () => {
    const reportOnly = confAfterStep('true')
    expect(reportOnly.match(/Content-Security-Policy-Report-Only "default-src /g)).toHaveLength(
      PAGE_LOCATIONS.length,
    )
    expect(reportOnly.match(FULL_POLICY)).toBeNull()
    expect(reportOnly.replaceAll('-Report-Only', '')).toBe(conf)
  })

  test.each([undefined, '', 'false'])('%j leaves the policy enforced', (value) => {
    expect(confAfterStep(value)).toBe(conf)
  })
})
