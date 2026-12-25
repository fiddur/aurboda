import { readFileSync } from 'node:fs'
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
const REPORT_ONLY = /add_header Content-Security-Policy-Report-Only "[^"]*" always;/g

describe('nginx.conf', () => {
  test('is read whole: every location is matched and none holds a nested block', () => {
    expect(locations.length).toBeGreaterThan(0)
    expect(locations).toHaveLength(conf.match(/^\s*location\s/gm)?.length ?? 0)
    expect(locations.filter(({ body }) => body.includes('{'))).toEqual([])
  })

  test('the server level sends the headers every response needs', () => {
    expect(outsideLocations).toContain(REFERRER_POLICY)
    expect(outsideLocations).toContain(NOSNIFF)
  })

  test('drops the backend copy of nosniff, so a proxied response carries it once', () => {
    expect(outsideLocations).toContain('proxy_hide_header X-Content-Type-Options;')
    const overriding = locations.filter(
      ({ body }) =>
        body.includes('proxy_hide_header') && !body.includes('proxy_hide_header X-Content-Type-Options;'),
    )
    expect(overriding.map(({ name }) => name)).toEqual([])
  })

  const withOwnHeaders = locations.filter(({ body }) => body.includes('add_header'))
  test.each(withOwnHeaders)('location $name repeats the server headers it does not inherit', ({ body }) => {
    expect(body).toContain(REFERRER_POLICY)
    expect(body).toContain(NOSNIFF)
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

  test('every page location sends the one report-only policy', () => {
    const pages = locations.filter(({ body }) => body.includes(FRAME_ANCESTORS))
    expect(pages.length).toBeGreaterThan(0)
    expect(pages.filter(({ body }) => !body.match(REPORT_ONLY)).map(({ name }) => name)).toEqual([])
    expect(new Set(conf.match(REPORT_ONLY)).size).toBe(1)
  })
})
