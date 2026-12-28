// @vitest-environment jsdom
import { AxiosError, type AxiosResponse } from 'axios'
import { type ComponentChildren, h, render } from 'preact'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: {} as { token?: string; user?: string } },
  page: {} as { data?: unknown; error?: unknown; isError?: boolean },
}))

// react-query's own build imports React, which only the bundler maps to Preact.
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    if (queryKey[0] === 'publicPost') return mocks.page
    if (queryKey.at(-1) === 'reactions') {
      return { data: [{ actor_uri: 'https://peer.example/u/ana', display_name: 'Ana', kind: 'like' }] }
    }
    return { data: [] }
  },
  useQueryClient: () => ({}),
}))
vi.mock('preact-iso', () => ({ useRoute: () => ({ params: { postId: 'p1', username: 'fredrik' } }) }))
vi.mock('../../state/auth', () => ({ auth: mocks.auth }))
vi.mock('../../state/api', () => ({ avatarUrl: () => '' }))
vi.mock('../Feed/FeedPostCard', () => ({
  FeedPostCard: ({ footer }: { footer?: ComponentChildren }) => h('article', {}, footer),
}))

import { PublicPost } from './index'

const root = document.createElement('div')
const show = () => {
  render(h(PublicPost, {}), root)
  return root.textContent
}
const failedWith = (status: number) =>
  new AxiosError('failed', undefined, undefined, undefined, { status } as AxiosResponse)

const loaded = {
  data: { post: { id: 'p1', like_count: 1, reply_count: 1, visibility: 'public' }, success: true },
}

describe('PublicPost', () => {
  beforeEach(() => {
    mocks.auth.value = { token: 't', user: 'fredrik' }
    mocks.page = loaded
  })

  afterEach(() => render(null, root))

  test('shows the author who reacted and the replies, without a click', () => {
    expect(show()).toContain('Ana')
    expect(root.textContent).toContain('🗨 1')
    expect(root.textContent).toContain('No replies yet.')
  })

  test.each([
    ['signed out', {}],
    ['signed in as someone else', { token: 't', user: 'alice' }],
  ])('shows neither to a visitor %s', (_label, auth) => {
    mocks.auth.value = auth
    show()
    expect(root.querySelector('article')).not.toBeNull()
    expect(root.querySelector('article')?.textContent).toBe('')
  })

  test('keeps the loaded post when a refetch fails', () => {
    mocks.page = { ...loaded, error: failedWith(502), isError: true }
    expect(show()).not.toContain('Post not found')
  })

  test('says so when a refetch finds the post gone', () => {
    mocks.page = { ...loaded, error: failedWith(404), isError: true }
    expect(show()).toContain('Post not found')
  })

  test('says so when the post never loaded', () => {
    mocks.page = { error: failedWith(502), isError: true }
    expect(show()).toContain('Post not found')
  })
})
