import type { NutrientFields, RecipePreview } from '@aurboda/api-spec'

/** A recipe as its page gives it. */
export type RecipeRead = Omit<RecipePreview, 'food_item_id' | 'saved'>

export type NutrientFieldName = keyof NutrientFields
