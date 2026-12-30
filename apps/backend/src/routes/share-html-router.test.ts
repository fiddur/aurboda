import type { SearchIndexing, SearchIndexingKind } from '@aurboda/api-spec'

import express from 'express'
import supertest from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import type { ResolvedChallenge } from '../services/challenge-card.ts'
import type { ResolvedPost } from '../services/post-card.ts'

import { robotsNoindex } from '../api/robots-header.ts'
import { createShareHtmlRouter, HOME_PAGE_PATH, type ShareHtmlDeps } from './share-html-router.ts'

const template = `<!doctype html>
<html lang="en"><head><title>Aurboda</title></head><body><div id="app"></div></body></html>`

const allOff: SearchIndexing = {
  articles: false,
  challenges: false,
  dashboards: false,
  exercises: false,
  posts: false,
  profile: false,
}

const allOn: SearchIndexing = {
  articles: true,
  challenges: true,
  dashboards: true,
  exercises: true,
  posts: true,
  profile: true,
}

const only = (kind: SearchIndexingKind): SearchIndexing => ({ ...allOff, [kind]: true })

const buildApp = (overrides: Partial<ShareHtmlDeps> = {}) => {
  const deps: ShareHtmlDeps = {
    apiBaseUrl: 'https://aurboda.net/api',
    indexablePages: async () => [],
    infoPagesIndexable: true,
    loadTemplate: async () => template,
    profileExists: async () => false,
    resolveChallenge: async () => null,
    resolveDashboard: async () => null,
    resolveExercise: async () => null,
    resolvePost: async () => null,
    searchIndexing: async () => allOff,
    webHost: 'https://aurboda.net',
    ...overrides,
  }
  const app = express()
  app.use(robotsNoindex)
  app.use(createShareHtmlRouter(deps))
  return app
}

const expectNoindex = (res: supertest.Response) => {
  expect(res.headers['x-robots-tag']).toBe('noindex')
  expect(res.text).toContain('<meta name="robots" content="noindex">')
  expect(res.text).not.toContain('rel="canonical"')
}

const expectIndexable = (res: supertest.Response, url: string) => {
  expect(res.headers['x-robots-tag']).toBeUndefined()
  expect(res.text).not.toContain('name="robots"')
  expect(res.text).toContain(`<link rel="canonical" href="${url}">`)
}

describe('GET /u/:username/:slug', () => {
  test('renders rich meta for a public dashboard', async () => {
    const app = buildApp({
      resolveDashboard: async () => ({
        is_public: true,
        name: 'My Training',
        updated_at: '2026-10-01T08:00:00.000Z',
      }),
    })
    const res = await supertest(app).get('/u/fiddur/abc123')
    expect(res.status).toBe(200)
    expect(res.type).toBe('text/html')
    expect(res.text).toContain('<title>My Training — Aurboda</title>')
    expect(res.text).toContain('property="og:title" content="My Training — Aurboda"')
    expect(res.text).toContain('property="og:url" content="https://aurboda.net/u/fiddur/abc123"')
    expect(res.headers['cache-control']).toBe('public, max-age=300')
    expectNoindex(res)
  })

  test('a public page stays noindex even where the information pages are indexable', async () => {
    const resolveDashboard = async () => ({
      is_public: true,
      name: 'My Training',
      updated_at: '2026-10-01T08:00:00.000Z',
    })
    for (const infoPagesIndexable of [true, false]) {
      expectNoindex(await supertest(buildApp({ infoPagesIndexable, resolveDashboard })).get('/u/fiddur/abc'))
    }
  })

  test('names the period a visitor sees on a period dashboard', async () => {
    const app = buildApp({
      resolveDashboard: async () => ({
        is_public: true,
        name: 'Month in data',
        period_label: 'October 2026',
        updated_at: '2026-10-01T08:00:00.000Z',
      }),
    })
    const res = await supertest(app).get('/u/fiddur/abc123')
    expect(res.text).toContain('<title>Month in data — October 2026 — Aurboda</title>')
    expect(res.text).toContain('content="Month in data — October 2026 — a public dashboard shared by fiddur')
  })

  test("uses the dashboard's author description in the meta when present", async () => {
    const app = buildApp({
      resolveDashboard: async () => ({
        description: 'Two years of training and its effect on sleep.',
        is_public: true,
        name: 'My Training',
        updated_at: '2026-10-01T08:00:00.000Z',
      }),
    })
    const res = await supertest(app).get('/u/fiddur/abc123')
    expect(res.text).toContain(
      'property="og:description" content="Two years of training and its effect on sleep."',
    )
  })

  test('does not leak an unlisted (non-public) dashboard name', async () => {
    const app = buildApp({
      resolveDashboard: async () => ({
        is_public: false,
        name: 'Secret Dashboard',
        updated_at: '2026-10-01T08:00:00.000Z',
      }),
    })
    const res = await supertest(app).get('/u/fiddur/abc123')
    expect(res.status).toBe(200)
    expect(res.text).not.toContain('Secret Dashboard')
    expect(res.text).toContain('<title>Aurboda</title>')
    expect(res.headers['cache-control']).toBe('public, max-age=60')
    expectNoindex(res)
  })

  const publicChallenge = (overrides: Partial<ResolvedChallenge> = {}): ResolvedChallenge => ({
    banner_updated_at: null,
    end_ts: '2999-02-01T00:00:00.000Z',
    id: 'c1',
    is_public: true,
    members: [{ cached_total: null, display_name: 'fiddur', is_host: true }],
    name: 'Step Count',
    spec: { aggregation: 'sum', pattern: 'steps', scorecard: null, source_type: 'metric', unit: 'steps' },
    start_ts: '2999-01-01T00:00:00.000Z',
    timezone: 'UTC',
    ...overrides,
  })

  test('renders rich meta for a public challenge when no dashboard matches', async () => {
    const app = buildApp({ resolveChallenge: async () => publicChallenge() })
    const res = await supertest(app).get('/u/fiddur/xyz')
    expect(res.text).toContain('<title>Step Count — Aurboda</title>')
    expect(res.text).toMatch(/og:description" content="Steps challenge, [^"]*Be the first to join/)
  })

  test("links a public challenge's ActivityPub object as an alternate", async () => {
    const app = buildApp({ resolveChallenge: async () => publicChallenge() })
    const res = await supertest(app).get('/u/fiddur/xyz')
    expect(res.text).toContain(
      '<link rel="alternate" type="application/activity+json" href="https://aurboda.net/users/fiddur/challenges/xyz">',
    )
  })

  test('an unlisted challenge page keeps the default meta and gets no ActivityPub link', async () => {
    const app = buildApp({ resolveChallenge: async () => publicChallenge({ is_public: false }) })
    const res = await supertest(app).get('/u/fiddur/xyz')
    expect(res.status).toBe(200)
    expect(res.text).not.toContain('Step Count')
    expect(res.text).not.toContain('application/activity+json')
  })

  test('counts who joined besides the host', async () => {
    const app = buildApp({
      resolveChallenge: async () =>
        publicChallenge({
          members: [
            { cached_total: null, display_name: 'fiddur', is_host: true },
            { cached_total: null, display_name: 'anna', is_host: false },
            { cached_total: null, display_name: 'bo', is_host: false },
          ],
        }),
    })
    const res = await supertest(app).get('/u/fiddur/xyz')
    expect(res.text).toMatch(/og:description" content="[^"]*· 2 joined\./)
  })

  test('an ended challenge says who took part and no longer invites to join', async () => {
    const app = buildApp({
      resolveChallenge: async () =>
        publicChallenge({ end_ts: '2000-02-01T00:00:00.000Z', start_ts: '2000-01-01T00:00:00.000Z' }),
    })
    const res = await supertest(app).get('/u/fiddur/xyz')
    const description = /og:description" content="([^"]*)"/.exec(res.text)?.[1]
    expect(description).toContain('· 1 took part.')
    expect(description).not.toMatch(/join/i)
  })

  const exercise = {
    activity_type: 'strength_training',
    activity_type_name: 'Strength training',
    field: 'sets.exercise',
    id: 'e1',
    is_public: true,
    name: 'Bench',
    value: 'Bench Press',
  }

  test('renders meta with the rendered image and oEmbed for a public exercise', async () => {
    const app = buildApp({ resolveExercise: async () => exercise })
    const res = await supertest(app).get('/u/fiddur/ex1')
    expect(res.text).toContain('<title>Bench — Aurboda</title>')
    expect(res.text).toContain(`property="og:description" content="Bench — fiddur's progress on Aurboda."`)
    expect(res.text).toContain(
      'property="og:image" content="https://aurboda.net/u/fiddur/ex1/opengraph-image.png"',
    )
    expect(res.text).toContain(
      'type="application/json+oembed" href="https://aurboda.net/oembed?url=https%3A%2F%2Faurboda.net%2Fu%2Ffiddur%2Fex1&amp;format=json"',
    )
    expect(res.headers['cache-control']).toBe('public, max-age=300')
  })

  test('does not leak an unlisted exercise name', async () => {
    const app = buildApp({ resolveExercise: async () => ({ ...exercise, is_public: false, name: 'Secret' }) })
    const res = await supertest(app).get('/u/fiddur/ex1')
    expect(res.status).toBe(200)
    expect(res.text).not.toContain('Secret')
    expect(res.text).toContain('<title>Aurboda</title>')
    expect(res.text).not.toContain('oembed')
    expect(res.text).toContain('property="og:image" content="https://aurboda.net/og-default.png"')
  })

  test('does not look up an exercise when a dashboard holds the slug', async () => {
    let asked = false
    const app = buildApp({
      resolveDashboard: async () => ({
        is_public: false,
        name: 'Hidden',
        updated_at: '2026-10-01T08:00:00.000Z',
      }),
      resolveExercise: async () => {
        asked = true
        return exercise
      },
    })
    const res = await supertest(app).get('/u/fiddur/ex1')
    expect(asked).toBe(false)
    expect(res.text).toContain('<title>Aurboda</title>')
  })

  test('answers 404 with the app shell and default meta for a slug of an unknown user', async () => {
    const res = await supertest(buildApp()).get('/u/ghost/nope')
    expect(res.status).toBe(404)
    expect(res.type).toBe('text/html')
    expect(res.text).toContain('<title>Aurboda</title>')
    expect(res.text).toContain('og:site_name')
    expect(res.text).toContain('<div id="app">')
    expectNoindex(res)
  })

  test("keeps 200 for a slug nothing public has, which may be the user's private dashboard", async () => {
    const res = await supertest(buildApp({ profileExists: async () => true })).get('/u/fiddur/nope')
    expect(res.status).toBe(200)
    expect(res.text).toContain('<title>Aurboda</title>')
    expectNoindex(res)
  })

  test('uses default meta for an invalid username without touching resolvers', async () => {
    let called = false
    const app = buildApp({
      resolveDashboard: async () => {
        called = true
        return { is_public: true, name: 'x', updated_at: '2026-10-01T08:00:00.000Z' }
      },
    })
    const res = await supertest(app).get('/u/Invalid..Name/abc')
    expect(called).toBe(false)
    expect(res.status).toBe(404)
    expect(res.text).toContain('<title>Aurboda</title>')
  })

  test('serves a minimal document when the template is unavailable', async () => {
    const app = buildApp({
      loadTemplate: async () => null,
      resolveDashboard: async () => ({
        is_public: true,
        name: 'My Training',
        updated_at: '2026-10-01T08:00:00.000Z',
      }),
    })
    const res = await supertest(app).get('/u/fiddur/abc')
    expect(res.text).toContain('property="og:title" content="My Training — Aurboda"')
    expect(res.text).toContain('<a href="https://aurboda.net/u/fiddur/abc">')
  })
})

describe('/u/* fallback', () => {
  test('serves the SPA shell with generic meta for a deeper/unknown path', async () => {
    const res = await supertest(buildApp()).get('/u/fiddur/abc/extra')
    expect(res.status).toBe(200)
    expect(res.text).toContain('<title>Aurboda</title>')
    expect(res.text).toContain('<div id="app">')
    expectNoindex(res)
  })

  test('treats a trailing slash like the path without it', async () => {
    const res = await supertest(buildApp({ profileExists: async () => true })).get('/u/fiddur/')
    expect(res.status).toBe(200)
    expect(res.text).toContain('<title>fiddur — Aurboda</title>')
    expect((await supertest(buildApp()).get('/u/ghost/')).status).toBe(404)
  })
})

describe('GET /u/:username', () => {
  test('renders profile meta when the profile exists', async () => {
    const app = buildApp({ profileExists: async () => true })
    const res = await supertest(app).get('/u/fiddur')
    expect(res.text).toContain('<title>fiddur — Aurboda</title>')
    expect(res.text).toContain('property="og:type" content="profile"')
    expect(res.headers['cache-control']).toBe('public, max-age=300')
    expectNoindex(res)
  })

  test('answers 404 with default meta when the profile does not exist', async () => {
    const res = await supertest(buildApp()).get('/u/ghost')
    expect(res.status).toBe(404)
    expect(res.text).toContain('<title>Aurboda</title>')
    expect(res.text).not.toContain('ghost — Aurboda')
    expect(res.headers['cache-control']).toBe('public, max-age=60')
    expectNoindex(res)
  })

  test('answers 404 for an invalid username without asking whether it exists', async () => {
    let asked = false
    const app = buildApp({
      profileExists: async () => {
        asked = true
        return true
      },
    })
    const res = await supertest(app).get('/u/Invalid..Name')
    expect(res.status).toBe(404)
    expect(asked).toBe(false)
  })
})

describe('GET the welcome page', () => {
  test('renders the site meta with an image, uncached so a deploy shows at once', async () => {
    const res = await supertest(buildApp()).get(HOME_PAGE_PATH)
    expect(res.status).toBe(200)
    expect(res.type).toBe('text/html')
    expect(res.text).toContain(
      '<title>Aurboda: see how your sleep, training and everyday life fit together</title>',
    )
    expect(res.text).toContain('property="og:image" content="https://aurboda.net/og-default.png"')
    expect(res.text).toContain('name="twitter:card" content="summary_large_image"')
    expect(res.text).toContain('<div id="app"></div>')
    expect(res.headers['cache-control']).toBe('no-cache')
    expectIndexable(res, 'https://aurboda.net/')
  })

  test('is noindex where the information pages are not indexable', async () => {
    const res = await supertest(buildApp({ infoPagesIndexable: false })).get(HOME_PAGE_PATH)
    expect(res.status).toBe(200)
    expect(res.text).toContain('property="og:url" content="https://aurboda.net/"')
    expectNoindex(res)
  })

  test('answers 503 without the template, so nginx serves the static SPA instead (#1533)', async () => {
    const res = await supertest(buildApp({ loadTemplate: async () => null })).get(HOME_PAGE_PATH)
    expect(res.status).toBe(503)
    expect(res.text).not.toContain('<html')
  })
})

describe('GET /blog', () => {
  test('renders the official feed meta with Atom discovery when it is on', async () => {
    const app = buildApp({
      readOfficialFeed: async () => ({
        remote_authors: ['bob@peer.example'],
        tags: ['aurboda', 'qs'],
        users: ['fiddur', 'alice'],
      }),
    })
    const res = await supertest(app).get('/blog')
    expect(res.text).toContain('<title>aurboda.net blog</title>')
    expectIndexable(res, 'https://aurboda.net/blog')
    expect(res.text).toContain(
      'content="Posts from fiddur, alice and @bob@peer.example tagged #aurboda or #qs."',
    )
    expect(res.text).toContain(
      'type="application/atom+xml" title="aurboda.net blog" href="https://aurboda.net/api/public/official-feed.atom">',
    )
    expect(res.headers['cache-control']).toBe('public, max-age=300')
  })

  test('is noindex where the information pages are not indexable', async () => {
    const app = buildApp({
      infoPagesIndexable: false,
      readOfficialFeed: async () => ({ remote_authors: [], tags: ['aurboda'], users: ['fiddur'] }),
    })
    const res = await supertest(app).get('/blog')
    expect(res.status).toBe(200)
    expect(res.text).toContain('<title>aurboda.net blog</title>')
    expectNoindex(res)
  })

  test('renders default meta when the official feed is off', async () => {
    for (const app of [
      buildApp(),
      buildApp({ readOfficialFeed: async () => ({ remote_authors: [], tags: [], users: [] }) }),
    ]) {
      const res = await supertest(app).get('/blog')
      expect(res.status).toBe(200)
      expect(res.text).toContain('<title>Aurboda</title>')
      expect(res.text).not.toContain('application/atom+xml')
      expect(res.headers['cache-control']).toBe('public, max-age=60')
      expectNoindex(res)
    }
  })
})

describe('GET /u/:username/articles', () => {
  test('renders blog meta with Atom discovery when the profile exists', async () => {
    const app = buildApp({ profileExists: async () => true, resolveDashboard: async () => null })
    const res = await supertest(app).get('/u/fiddur/articles')
    expect(res.text).toContain("<title>fiddur's blog — Aurboda</title>")
    expect(res.text).toContain('property="og:url" content="https://aurboda.net/u/fiddur/articles"')
    expectNoindex(res)
    expect(res.text).toContain(
      'type="application/atom+xml" title="fiddur\'s blog — Aurboda" href="https://aurboda.net/api/public/fiddur/articles.atom">',
    )
    expect(res.headers['cache-control']).toBe('public, max-age=300')
  })

  test('is not resolved as a dashboard slug', async () => {
    let looked = false
    const app = buildApp({
      profileExists: async () => true,
      resolveDashboard: async () => {
        looked = true
        return null
      },
    })
    await supertest(app).get('/u/fiddur/articles')
    expect(looked).toBe(false)
  })

  test('answers 404 with default meta for an unknown or invalid profile', async () => {
    expect((await supertest(buildApp()).get('/u/Invalid..Name/articles')).status).toBe(404)
    const res = await supertest(buildApp()).get('/u/ghost/articles')
    expect(res.status).toBe(404)
    expect(res.text).toContain('<title>Aurboda</title>')
    expect(res.text).not.toContain('application/atom+xml')
    expect(res.headers['cache-control']).toBe('public, max-age=60')
  })
})

describe('GET /u/:username/posts/:postId', () => {
  const postId = '11111111-2222-4333-8444-555555555555'
  const publicPost = (overrides: Partial<Extract<ResolvedPost, { is_public: true }>> = {}): ResolvedPost => ({
    created_at: '2026-11-01T07:30:00.000Z',
    description: 'Felt great today',
    is_public: true,
    kind: 'activity',
    title: 'Morning run',
    updated_at: '2026-11-01T08:00:00.000Z',
    ...overrides,
  })

  test('renders article meta for a public article, with the post card as its image', async () => {
    const app = buildApp({
      resolvePost: async () =>
        publicPost({ description: 'Two weeks of sleep data.', kind: 'article', title: 'Sleep & HRV' }),
    })
    const res = await supertest(app).get(`/u/fiddur/posts/${postId}`)
    expect(res.text).toContain('<title>Sleep &amp; HRV — Aurboda</title>')
    expect(res.text).toContain('property="og:type" content="article"')
    expect(res.text).toContain('property="og:description" content="Two weeks of sleep data."')
    expect(res.text).toContain(`property="og:url" content="https://aurboda.net/u/fiddur/posts/${postId}"`)
    expect(res.text).toContain(
      `property="og:image" content="https://aurboda.net/u/fiddur/posts/${postId}/opengraph-image.png"`,
    )
    expect(res.text).toContain('href="https://aurboda.net/api/public/fiddur/articles.atom"')
    expect(res.text).toContain('"@type":"Article"')
    expect(res.headers['cache-control']).toBe('public, max-age=300')
    expectNoindex(res)
  })

  test('renders post meta for a public activity post', async () => {
    const app = buildApp({ resolvePost: async () => publicPost() })
    const res = await supertest(app).get(`/u/fiddur/posts/${postId}`)
    expect(res.text).toContain('<title>Morning run — Aurboda</title>')
    expect(res.text).toContain('property="og:title" content="Morning run — Aurboda"')
    expect(res.text).toContain('property="og:type" content="article"')
    expect(res.text).toContain('property="og:description" content="Felt great today"')
    expect(res.text).toContain(
      `property="og:image" content="https://aurboda.net/u/fiddur/posts/${postId}/opengraph-image.png"`,
    )
    expect(res.text).toContain('"@type":"SocialMediaPosting"')
    expect(res.text).toContain('"datePublished":"2026-11-01T07:30:00.000Z"')
    expect(res.text).not.toContain('application/atom+xml')
    expect(res.headers['cache-control']).toBe('public, max-age=300')
  })

  test('falls back to a generic description for a post with nothing to say', async () => {
    const app = buildApp({
      resolvePost: async () => publicPost({ description: '', kind: 'reply', title: 'Hi' }),
    })
    const res = await supertest(app).get(`/u/fiddur/posts/${postId}`)
    expect(res.text).toContain('property="og:description" content="A post by fiddur on Aurboda."')
  })

  test('does not describe an unlisted or followers-only post', async () => {
    const app = buildApp({ resolvePost: async () => ({ is_public: false }) })
    const res = await supertest(app).get(`/u/fiddur/posts/${postId}`)
    expect(res.status).toBe(200)
    expectNoindex(res)
    expect(res.text).toContain('<title>Aurboda</title>')
    expect(res.text).toContain('content="https://aurboda.net/og-default.png"')
    expect(res.headers['cache-control']).toBe('public, max-age=60')
  })

  test('answers 404 for a post of an unknown user, and for a malformed id without resolving it', async () => {
    let calls = 0
    const app = buildApp({
      resolvePost: async () => {
        calls++
        return null
      },
    })
    const res = await supertest(app).get(`/u/ghost/posts/${postId}`)
    expect(res.status).toBe(404)
    expect(res.text).toContain('<title>Aurboda</title>')
    expectNoindex(res)
    expect((await supertest(app).get('/u/fiddur/posts/not-a-uuid')).status).toBe(404)
    expect((await supertest(app).get(`/u/Invalid..Name/posts/${postId}`)).status).toBe(404)
    expect(calls).toBe(1)
  })

  test('keeps 200 for a post that did not resolve under a known user, like one that is not public', async () => {
    const app = buildApp({ profileExists: async () => true })
    const res = await supertest(app).get(`/u/fiddur/posts/${postId}`)
    expect(res.status).toBe(200)
    expect(res.text).toContain('<title>Aurboda</title>')
    expectNoindex(res)
  })
})

describe('GET an information page', () => {
  test.each(['help', 'changelog', 'privacy', 'terms'])(
    '/info-pages/%s has its own title, description and canonical',
    async (page) => {
      const res = await supertest(buildApp()).get(`/info-pages/${page}`)
      expect(res.status).toBe(200)
      expect(res.type).toBe('text/html')
      expect(res.headers['cache-control']).toBe('no-cache')
      expect(res.text).not.toContain('<title>Aurboda</title>')
      expect(res.text).toMatch(/<meta name="description" content="[^"]+">/)
      expect(res.text).toContain('<div id="app"></div>')
      expectIndexable(res, `https://aurboda.net/${page}`)
    },
  )

  test('names the page in its title', async () => {
    const res = await supertest(buildApp()).get('/info-pages/help')
    expect(res.text).toContain('<title>Help &amp; support — Aurboda</title>')
  })

  test('is noindex where the information pages are not indexable', async () => {
    const res = await supertest(buildApp({ infoPagesIndexable: false })).get('/info-pages/terms')
    expect(res.status).toBe(200)
    expect(res.text).toContain('<title>Terms of Service — Aurboda</title>')
    expect(res.text).toContain('property="og:url" content="https://aurboda.net/terms"')
    expectNoindex(res)
  })

  test('answers 503 without the template, so nginx serves the static SPA instead', async () => {
    const res = await supertest(buildApp({ loadTemplate: async () => null })).get('/info-pages/help')
    expect(res.status).toBe(503)
    expect(res.text).not.toContain('<html')
  })

  test('answers 404 JSON for an unknown page', async () => {
    for (const page of ['settings', 'toString']) {
      const res = await supertest(buildApp()).get(`/info-pages/${page}`)
      expect(res.status).toBe(404)
      expect(res.type).toBe('application/json')
      expect(res.headers['x-robots-tag']).toBe('noindex')
    }
  })
})

describe('GET /robots.txt', () => {
  const aiGroup = (text: string) => text.trim().split('\n\n').at(-1) ?? ''

  test('serves the allow list as cacheable plain text', async () => {
    const res = await supertest(buildApp()).get('/robots.txt')
    expect(res.status).toBe(200)
    expect(res.type).toBe('text/plain')
    expect(res.headers['cache-control']).toBe('public, max-age=3600')
    expect(res.text).toContain('User-agent: GPTBot')
    expect(res.text).toContain('User-agent: *')
    expect(res.text).toContain('\nSitemap: https://aurboda.net/sitemap.xml\n')
  })

  test('opens the information pages to AI crawlers only where they are indexable', async () => {
    const open = await supertest(buildApp()).get('/robots.txt')
    expect(aiGroup(open.text)).toContain('Allow: /help$')
    const closed = await supertest(buildApp({ infoPagesIndexable: false })).get('/robots.txt')
    expect(aiGroup(closed.text)).not.toContain('Allow: /help')
  })

  test('opens exactly the listed user pages to AI crawlers', async () => {
    const app = buildApp({
      indexablePages: async () => [
        { path: '/' },
        { path: '/u/fiddur' },
        { lastmod: '2026-11-01T08:00:00.000Z', path: '/u/fiddur/abc' },
      ],
    })
    const ai = aiGroup((await supertest(app).get('/robots.txt')).text).split('\n')
    expect(ai.filter((line) => line.startsWith('Allow: /u/'))).toEqual([
      'Allow: /u/fiddur$',
      'Allow: /u/fiddur/abc$',
    ])
  })

  test('serves the file without user pages when the list is unavailable', async () => {
    const app = buildApp({
      indexablePages: async () => {
        throw new Error('database down')
      },
    })
    const res = await supertest(app).get('/robots.txt')
    expect(res.status).toBe(200)
    expect(aiGroup(res.text)).not.toContain('/u/')
    expect(aiGroup(res.text)).toContain('Allow: /help$')
  })
})

describe('GET /sitemap.xml', () => {
  test('serves the listed pages as a cacheable, noindex sitemap', async () => {
    const app = buildApp({
      indexablePages: async () => [
        { path: '/' },
        { lastmod: '2026-11-01T08:00:00.000Z', path: '/u/fiddur/abc' },
      ],
    })
    const res = await supertest(app).get('/sitemap.xml')
    expect(res.status).toBe(200)
    expect(res.type).toBe('application/xml')
    expect(res.headers['cache-control']).toBe('public, max-age=600')
    expect(res.headers['x-robots-tag']).toBe('noindex')
    expect(res.text).toContain('<loc>https://aurboda.net/</loc>')
    expect(res.text).toContain(
      '<url><loc>https://aurboda.net/u/fiddur/abc</loc><lastmod>2026-11-01T08:00:00.000Z</lastmod></url>',
    )
  })

  test('an empty list is a valid empty urlset', async () => {
    const res = await supertest(buildApp()).get('/sitemap.xml')
    expect(res.status).toBe(200)
    expect(res.text).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n</urlset>')
  })

  test('answers 503 while the list is unavailable', async () => {
    const app = buildApp({
      indexablePages: async () => {
        throw new Error('database down')
      },
    })
    const res = await supertest(app).get('/sitemap.xml')
    expect(res.status).toBe(503)
  })
})

describe('search indexing switches', () => {
  const postId = '11111111-2222-4333-8444-555555555555'
  const updated_at = '2026-10-01T08:00:00.000Z'
  const post = (kind: 'activity' | 'article'): ResolvedPost => ({
    created_at: '2026-11-01T07:30:00.000Z',
    description: 'Felt great today',
    is_public: true,
    kind,
    title: 'Morning run',
    updated_at,
  })
  const challenge = (is_public: boolean): ResolvedChallenge => ({
    banner_updated_at: null,
    end_ts: '2999-02-01T00:00:00.000Z',
    id: 'c1',
    is_public,
    members: [{ cached_total: null, display_name: 'fiddur', is_host: true }],
    name: 'Step Count',
    spec: { aggregation: 'sum', pattern: 'steps', scorecard: null, source_type: 'metric', unit: 'steps' },
    start_ts: '2999-01-01T00:00:00.000Z',
    timezone: 'UTC',
  })
  const exercise = (is_public: boolean) => ({
    activity_type: 'strength_training',
    activity_type_name: 'Strength training',
    field: 'sets.exercise',
    id: 'e1',
    is_public,
    name: 'Bench',
    value: 'Bench Press',
  })

  const pages: {
    name: string
    kind: SearchIndexingKind
    path: string
    url: string
    deps: Partial<ShareHtmlDeps>
  }[] = [
    {
      deps: { profileExists: async () => true },
      kind: 'profile',
      name: 'profile',
      path: '/u/fiddur',
      url: 'https://aurboda.net/u/fiddur',
    },
    {
      deps: { profileExists: async () => true },
      kind: 'articles',
      name: 'article list',
      path: '/u/fiddur/articles',
      url: 'https://aurboda.net/u/fiddur/articles',
    },
    {
      deps: { resolvePost: async () => post('article') },
      kind: 'articles',
      name: 'article',
      path: `/u/fiddur/posts/${postId}`,
      url: `https://aurboda.net/u/fiddur/posts/${postId}`,
    },
    {
      deps: { resolvePost: async () => post('activity') },
      kind: 'posts',
      name: 'activity post',
      path: `/u/fiddur/posts/${postId}`,
      url: `https://aurboda.net/u/fiddur/posts/${postId}`,
    },
    {
      deps: { resolveDashboard: async () => ({ is_public: true, name: 'My Training', updated_at }) },
      kind: 'dashboards',
      name: 'dashboard',
      path: '/u/fiddur/abc',
      url: 'https://aurboda.net/u/fiddur/abc',
    },
    {
      deps: { resolveChallenge: async () => challenge(true) },
      kind: 'challenges',
      name: 'challenge',
      path: '/u/fiddur/xyz',
      url: 'https://aurboda.net/u/fiddur/xyz',
    },
    {
      deps: { resolveExercise: async () => exercise(true) },
      kind: 'exercises',
      name: 'exercise',
      path: '/u/fiddur/ex1',
      url: 'https://aurboda.net/u/fiddur/ex1',
    },
  ]

  test.each(pages)(
    'a public $name page is indexable with its switch on',
    async ({ deps, kind, path, url }) => {
      const asked: string[] = []
      const app = buildApp({
        ...deps,
        searchIndexing: async (username) => {
          asked.push(username)
          return only(kind)
        },
      })
      const res = await supertest(app).get(path)
      expect(res.status).toBe(200)
      expectIndexable(res, url)
      expect(res.headers['cache-control']).toBe('public, max-age=300')
      expect(asked).toEqual(['fiddur'])
    },
  )

  test.each(pages)(
    'a public $name page stays noindex with only the other switches on',
    async ({ deps, kind, path }) => {
      const res = await supertest(
        buildApp({ ...deps, searchIndexing: async () => ({ ...allOn, [kind]: false }) }),
      ).get(path)
      expect(res.status).toBe(200)
      expectNoindex(res)
    },
  )

  test('an article follows the articles switch and not the posts one, an activity post the other way round', async () => {
    const article = { resolvePost: async () => post('article') }
    const activity = { resolvePost: async () => post('activity') }
    const path = `/u/fiddur/posts/${postId}`
    const url = `https://aurboda.net${path}`
    expectNoindex(
      await supertest(buildApp({ ...article, searchIndexing: async () => only('posts') })).get(path),
    )
    expectIndexable(
      await supertest(buildApp({ ...article, searchIndexing: async () => only('articles') })).get(path),
      url,
    )
    expectNoindex(
      await supertest(buildApp({ ...activity, searchIndexing: async () => only('articles') })).get(path),
    )
    expectIndexable(
      await supertest(buildApp({ ...activity, searchIndexing: async () => only('posts') })).get(path),
      url,
    )
  })

  test('a public dashboard with only the challenges switch on stays noindex', async () => {
    const app = buildApp({
      resolveDashboard: async () => ({ is_public: true, name: 'My Training', updated_at }),
      searchIndexing: async () => only('challenges'),
    })
    expectNoindex(await supertest(app).get('/u/fiddur/abc'))
  })

  test.each([
    {
      deps: { resolveDashboard: async () => ({ is_public: false, name: 'Hidden', updated_at }) },
      name: 'dashboard',
      path: '/u/fiddur/abc',
    },
    { deps: { resolveChallenge: async () => challenge(false) }, name: 'challenge', path: '/u/fiddur/xyz' },
    { deps: { resolveExercise: async () => exercise(false) }, name: 'exercise', path: '/u/fiddur/ex1' },
    {
      deps: { resolvePost: async () => ({ is_public: false }) as const },
      name: 'followers-only post',
      path: `/u/fiddur/posts/${postId}`,
    },
  ])(
    'an unlisted $name stays noindex with every switch on, without reading the setting',
    async ({ deps, path }) => {
      let asked = false
      const app = buildApp({
        ...deps,
        profileExists: async () => true,
        searchIndexing: async () => {
          asked = true
          return allOn
        },
      })
      const res = await supertest(app).get(path)
      expect(res.status).toBe(200)
      expectNoindex(res)
      expect(asked).toBe(false)
    },
  )

  test('does not read the setting for an unknown user', async () => {
    let asked = false
    const app = buildApp({
      searchIndexing: async () => {
        asked = true
        return allOn
      },
    })
    expect((await supertest(app).get('/u/ghost')).status).toBe(404)
    expect((await supertest(app).get('/u/ghost/articles')).status).toBe(404)
    expect((await supertest(app).get('/u/ghost/abc')).status).toBe(404)
    expect(asked).toBe(false)
  })

  test('a setting that cannot be read gives noindex and still serves the page', async () => {
    const app = buildApp({
      resolveDashboard: async () => ({ is_public: true, name: 'My Training', updated_at }),
      searchIndexing: async () => {
        throw new Error('database down')
      },
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await supertest(app).get('/u/fiddur/abc')
    expect(res.status).toBe(200)
    expect(res.text).toContain('<title>My Training — Aurboda</title>')
    expectNoindex(res)
    expect(errors).toHaveBeenCalled()
    errors.mockRestore()
  })
})
