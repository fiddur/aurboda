/**
 * SVG icons used to be stored as uploaded, scripts included. This one-shot, per-user cleanup
 * sanitizes the stored ones as an upload is now. One that cannot be read is left as it is: the
 * headers it is served with keep it inert. Completion is recorded via `sync_state`
 * (provider='aurboda', data_type='svg_icon_sanitization').
 */

import { getSyncState, listSvgIcons, updateIconData, upsertSyncState } from '../db/index.ts'
import { sanitizedSvgIcon } from './icons.ts'

const DATA_TYPE = 'svg_icon_sanitization'

const defaultDeps = { getSyncState, listSvgIcons, updateIconData, upsertSyncState }

export type SanitizeStoredSvgIconsDeps = typeof defaultDeps

export const sanitizeStoredSvgIcons = async (
  user: string,
  deps: SanitizeStoredSvgIconsDeps = defaultDeps,
): Promise<{ sanitized: number; unreadable: number; skipped: boolean }> => {
  const state = await deps.getSyncState(user, 'aurboda', DATA_TYPE)
  if (state?.status === 'idle' && state.last_sync_time) return { sanitized: 0, skipped: true, unreadable: 0 }

  let sanitized = 0
  let unreadable = 0
  for (const { id, data } of await deps.listSvgIcons(user)) {
    const clean = await sanitizedSvgIcon(data)
    if (!clean) {
      unreadable++
    } else if (!clean.equals(data)) {
      await deps.updateIconData(user, id, clean)
      sanitized++
    }
  }

  await deps.upsertSyncState(user, {
    data_type: DATA_TYPE,
    last_sync_time: new Date(),
    provider: 'aurboda',
    status: 'idle',
  })
  return { sanitized, skipped: false, unreadable }
}
