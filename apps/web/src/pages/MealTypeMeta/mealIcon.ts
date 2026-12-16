import type { UpdateSettingsInput } from '@aurboda/api-spec'

/** Only the meal type's own key: the server merges it into the stored icons, and `''` clears it. */
export const mealIconUpdate = (mealType: string, icon: string | undefined): UpdateSettingsInput => ({
  item_icons: { [`meal:${mealType}`]: icon ?? '' },
})
