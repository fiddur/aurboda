import { describe, expect, test } from 'vitest'

import { sanitizeStoredSvgIcons, type SanitizeStoredSvgIconsDeps } from './sanitize-stored-svg-icons.ts'

const CLEAN = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"></circle></svg>'
const HOSTILE =
  '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><circle r="10"></circle></svg>'
const UNREADABLE = '<html><script>alert(3)</script></html>'

const setup = (icons: Record<string, string>) => {
  const stored = new Map<string, Buffer>(Object.entries(icons).map(([id, svg]) => [id, Buffer.from(svg)]))
  const updates: string[] = []
  const states: Parameters<SanitizeStoredSvgIconsDeps['upsertSyncState']>[1][] = []
  const deps: SanitizeStoredSvgIconsDeps = {
    getSyncState: async () => states.at(-1) ?? null,
    listSvgIcons: async () => [...stored].map(([id, data]) => ({ data, id })),
    updateIconData: async (_user, id, data) => {
      updates.push(id)
      stored.set(id, data)
    },
    upsertSyncState: async (_user, state) => {
      states.push(state)
    },
  }
  return { deps, states, stored, updates }
}

describe('sanitizeStoredSvgIcons', () => {
  test('sanitizes a hostile icon and leaves clean and unreadable ones alone', async () => {
    const { deps, states, stored, updates } = setup({
      clean: CLEAN,
      hostile: HOSTILE,
      unreadable: UNREADABLE,
    })

    const result = await sanitizeStoredSvgIcons('alice', deps)

    expect(result).toEqual({ sanitized: 1, skipped: false, unreadable: 1 })
    expect(updates).toEqual(['hostile'])
    expect(stored.get('hostile')!.toString()).toBe(CLEAN)
    expect(stored.get('unreadable')!.toString()).toBe(UNREADABLE)
    expect(states).toEqual([
      {
        data_type: 'svg_icon_sanitization',
        last_sync_time: expect.any(Date),
        provider: 'aurboda',
        status: 'idle',
      },
    ])
  })

  test('runs once per user', async () => {
    const { deps, stored, updates } = setup({})
    await sanitizeStoredSvgIcons('alice', deps)
    stored.set('later', Buffer.from(HOSTILE))

    expect(await sanitizeStoredSvgIcons('alice', deps)).toEqual({
      sanitized: 0,
      skipped: true,
      unreadable: 0,
    })
    expect(updates).toEqual([])
  })
})
