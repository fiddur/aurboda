import type { NutrientFields, RecipePreview } from '@aurboda/api-spec'

import type { IngredientRow } from './ingredient-rows.ts'

/** A recipe as its page gives it. */
export interface RecipeRead extends Omit<RecipePreview, 'food_item_id' | 'saved'> {
  /** The lines of `ingredients`, taken apart. They are not part of the preview. */
  ingredient_rows: IngredientRow[]
}

export type NutrientFieldName = keyof NutrientFields
