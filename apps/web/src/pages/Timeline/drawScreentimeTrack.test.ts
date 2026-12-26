import { describe, expect, it } from 'vitest'

import { buildScreentimeTooltipHtml } from './drawScreentimeTrack'

const tooltip = (path: string[], color: string) =>
  buildScreentimeTooltipHtml(
    {
      categories: [{ path, total_sec: 600 }],
      end: new Date('2026-01-01T01:00:00Z'),
      start: new Date('2026-01-01T00:00:00Z'),
      total_sec: 600,
    },
    [{ color, id: 'c1', ignore_case: false, name: [path[0]!], rule_type: 'none', score: 0, sort_order: 0 }],
  )

describe('buildScreentimeTooltipHtml', () => {
  it('shows the category, its colour and its subcategories', () => {
    const html = tooltip(['Work', 'Code', 'Web'], '#22c55e')
    expect(html).toContain('background:#22c55e;')
    expect(html).toContain('<strong>Work</strong> <span>10m</span>')
    expect(html).toContain('Code &gt; Web <span>10m</span>')
  })

  it('escapes category names', () => {
    const html = tooltip(['<b>x</b>', '<i>y</i>'], '#22c55e')
    expect(html).toContain('<strong>&lt;b&gt;x&lt;/b&gt;</strong>')
    expect(html).toContain('&lt;i&gt;y&lt;/i&gt; <span>')
    expect(html).not.toMatch(/<[bi]>/)
  })

  it('drops a colour that would break out of the style attribute', () => {
    const html = tooltip(['Work'], '"><img src=x onerror=alert(1)>')
    expect(html).toContain('background:transparent;')
    expect(html).not.toContain('<img')
  })
})
