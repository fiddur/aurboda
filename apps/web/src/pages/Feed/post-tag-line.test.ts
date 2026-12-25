// @vitest-environment jsdom
import type { FeedPost } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { bodyShowsContentHtml, postTagLine, replyHtml } from './post-tag-line'

const base = {
  content: '<p>Run <a class="mention hashtag">#<span>aurboda</span></a></p>',
  created_at: '2026-07-01T00:00:00.000Z',
  id: 'p1',
  kind: 'activity',
  tags: ['aurboda', 'running'],
  visibility: 'public',
} as unknown as FeedPost

describe('postTagLine', () => {
  test('a body of plain content HTML already links the tags', () => {
    expect(bodyShowsContentHtml(base, false)).toBe(true)
    expect(postTagLine(base, false)).toEqual([])
  })

  test('a native body lists the tags', () => {
    const withMetrics = { ...base, metrics: {} } as unknown as FeedPost
    expect(postTagLine(withMetrics, false)).toEqual(['aurboda', 'running'])
    const reply = { ...base, content: undefined, kind: 'reply', message: '**Hi**' } as unknown as FeedPost
    expect(postTagLine(reply, true)).toEqual(['aurboda', 'running'])
    expect(replyHtml(reply)).toContain('<strong>Hi</strong>')
  })

  test('a reply a connected app made shows its content HTML, not its message as markdown', () => {
    const reply = { ...base, kind: 'reply', message: '**Hi** #aurboda' } as FeedPost
    expect(replyHtml(reply)).toBe(base.content)
    expect(postTagLine(reply, true)).toEqual([])
  })

  test('an exercise post without structure or exercise falls back to content', () => {
    const exercise = { ...base, kind: 'exercise' } as FeedPost
    expect(bodyShowsContentHtml(exercise, false)).toBe(true)
    expect(
      bodyShowsContentHtml({ ...exercise, exercise: { name: 'Squat' } } as unknown as FeedPost, false),
    ).toBe(false)
  })

  test('a dashboard post without structure or payload falls back to content', () => {
    const dashboard = { ...base, kind: 'dashboard' } as FeedPost
    expect(bodyShowsContentHtml(dashboard, false)).toBe(true)
    expect(
      bodyShowsContentHtml({ ...dashboard, dashboard: { name: 'Home' } } as unknown as FeedPost, false),
    ).toBe(false)
  })

  test('a text post renders its content HTML, so the tags are not repeated', () => {
    const text = { ...base, kind: 'text', message: 'Hi #aurboda' } as FeedPost
    expect(bodyShowsContentHtml(text, false)).toBe(true)
    expect(postTagLine(text, true)).toEqual([])
  })

  test('an article renders its own blocks', () => {
    const article = {
      ...base,
      article: { blocks: [], title: 'T' },
      kind: 'article',
    } as unknown as FeedPost
    expect(postTagLine(article, false)).toEqual(['aurboda', 'running'])
  })
})
