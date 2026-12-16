import type { Queryable } from './pool.ts'

import { type ItemIconIndex, type RekeyedItemIcons, rekeyItemIcons } from '../services/item-icons.ts'

/**
 * Re-keys the stored `item_icons` by id (#2366), dropping a name key that names no item. Takes the
 * settings lock, as every settings writer does, so a concurrent write is not lost. Idempotent. Queries
 * through `db` itself: `connection.ts` runs this, and `import/no-cycle` forbids importing it back.
 */
export const rekeyStoredItemIcons = async (db: Queryable): Promise<Omit<RekeyedItemIcons, 'icons'>> => {
  await db.query(`SELECT pg_advisory_xact_lock(hashtext('user_settings'))`)
  const stored = await db.query<{ settings: Record<string, unknown> }>(
    `SELECT settings FROM user_settings LIMIT 1`,
  )
  const settings = stored.rows[0]?.settings
  const fromTagIcons = settings?.item_icons == null && settings?.tag_icons != null
  const icons = (settings?.item_icons ?? settings?.tag_icons) as Record<string, string> | undefined
  if (!icons || Object.keys(icons).length === 0) return { discarded: 0, dropped: 0, rekeyed: 0 }

  const types = await db.query<ItemIconIndex['types'][number]>(
    `SELECT name, display_name, aliases FROM activity_type_definitions`,
  )
  const categories = await db.query<ItemIconIndex['categories'][number]>(
    `SELECT id, name FROM screentime_categories`,
  )
  const index: ItemIconIndex = { categories: categories.rows, types: types.rows }
  const result = rekeyItemIcons(icons, index, { dropUnmatched: true })
  const { icons: rekeyed, ...counts } = result
  if (counts.rekeyed > 0 || counts.discarded > 0 || counts.dropped > 0 || fromTagIcons) {
    await db.query(
      `UPDATE user_settings
          SET settings = jsonb_set(settings - 'tag_icons', '{item_icons}', $1::jsonb), updated_at = NOW()`,
      [JSON.stringify(rekeyed)],
    )
  }
  return counts
}
