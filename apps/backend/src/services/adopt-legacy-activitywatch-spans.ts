import type { ActivityNotifier } from './deduction-queue.ts'

import { withUserTransaction } from '../db/connection.ts'
import { getScreentimeCategories } from '../db/index.ts'
import {
  hasLegacyActivityWatchSpans,
  lockActivityWatchSpans,
  reconcileActivityWatchSpans,
} from './activitywatch-spans.ts'
import { auditInfo } from './audit-log.ts'
import { ensureAllCategoriesHaveTypes } from './screentime-category-sync.ts'

const inFlight = new Map<string, Promise<void>>()

const adopt = async (user: string, notify?: ActivityNotifier) => {
  const result = await withUserTransaction(user, async (tx) => {
    await lockActivityWatchSpans(tx)
    if (!(await hasLegacyActivityWatchSpans(tx))) return undefined
    const categories = await getScreentimeCategories(tx)
    if (categories.some((c) => !c.activity_type_name)) {
      await ensureAllCategoriesHaveTypes(user, categories, tx)
    }
    return reconcileActivityWatchSpans(tx, categories)
  })
  if (result?.changed) notify?.(user, '*', result.changed.start, result.changed.end)
  if (result && (result.deduplicated || result.removed || result.upserted)) {
    const { deduplicated, removed, upserted } = result
    await auditInfo(user, 'data', 'Adopted legacy ActivityWatch spans', { deduplicated, removed, upserted })
  }
}

// Runs the whole-history rebuild outside the upload that found legacy spans.
// Callers do not await it; tests await the returned promise.
export const adoptLegacyActivityWatchSpans = (user: string, notify?: ActivityNotifier): Promise<void> => {
  const running = inFlight.get(user)
  if (running) return running
  const run = adopt(user, notify)
    .catch((err) => console.error(`⚠️ Legacy ActivityWatch span adoption failed for ${user}:`, err))
    .finally(() => inFlight.delete(user))
  inFlight.set(user, run)
  return run
}
