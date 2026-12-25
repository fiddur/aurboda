// @vitest-environment jsdom
import type { ChallengeShare } from '@aurboda/api-spec'

import { h, render } from 'preact'
import { describe, expect, test } from 'vitest'

import { ChallengeShareContent } from './ChallengeShareContent'

const share = (url: string, identity_base_url: string): ChallengeShare => ({
  name: 'December steps',
  result: {
    member_count: 1,
    podium: [{ display_name: 'bob', identity_base_url, rank: 1, total: 10 }],
    unit: 'steps',
  },
  url,
})

const show = (challenge: ChallengeShare): HTMLDivElement => {
  const root = document.createElement('div')
  render(h(ChallengeShareContent, { challenge }), root)
  return root
}

describe('ChallengeShareContent', () => {
  test('links the challenge and the podium to http(s) pages', () => {
    const root = show(share('https://peer.example/u/alice/abc', 'https://peer.example/u/bob'))
    expect([...root.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      'https://peer.example/u/bob',
      'https://peer.example/u/alice/abc',
    ])
  })

  test('shows any other URL as plain text', () => {
    const root = show(share('javascript:alert(1)', 'javascript:alert(2)'))
    expect(root.querySelector('a')).toBeNull()
    expect(root.querySelector('span.challenge-podium-name')?.textContent).toBe('@bob')
    expect(root.textContent).toContain('javascript:alert(1)')
  })
})
