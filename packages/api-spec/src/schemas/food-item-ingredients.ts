/** Apart from the food items, since the recipes these are imported from take ingredients too. */

import { z } from 'zod'

/**
 * An ingredient's amount: a quantity, or a count of one of the food's portions. The food's nutrients are scaled by
 * quantity/default_quantity, or by portion_count × portion.base_equivalent / default_quantity.
 */
export const ingredientAmountFields = {
  quantity: z.number().optional().meta({
    description:
      'Amount used, in `unit` — legacy path. Ignored when `food_item_portion_id` is set (the backend stores `portion_count` here for display). Either `quantity` or (`food_item_portion_id` + `portion_count`) must be provided.',
  }),
  unit: z.string().max(100).optional().meta({ description: 'Unit for quantity (legacy free-form path)' }),
  food_item_portion_id: z.string().uuid().optional().meta({
    description:
      'Optional portion id (a food_item_portions row belonging to the ingredient food). When set, the ingredient\'s contribution is scaled by `portion_count × portion.base_equivalent / ingredient.default_quantity`, mirroring meals. Lets a recipe say e.g. "2 brödkaka".',
  }),
  portion_count: z.number().positive().optional().meta({
    description: 'Required when `food_item_portion_id` is set: how many of that portion the recipe uses.',
  }),
}

type IngredientAmountFields = Partial<
  Record<'portion_count' | 'quantity', number> & Record<'food_item_portion_id', string>
>

export const withIngredientAmount = <T extends z.ZodType<IngredientAmountFields>>(schema: T): T =>
  schema
    .refine((body) => body.food_item_portion_id === undefined || typeof body.portion_count === 'number', {
      message: 'portion_count is required when food_item_portion_id is set',
      path: ['portion_count'],
    })
    .refine((body) => body.food_item_portion_id !== undefined || typeof body.quantity === 'number', {
      message: 'quantity is required when no food_item_portion_id is set',
      path: ['quantity'],
    })

export const foodItemIngredientFields = {
  ingredient_food_item_id: z
    .string()
    .uuid()
    .meta({ description: 'ID of the food item used as an ingredient (per-user OR central library)' }),
  ...ingredientAmountFields,
  sort_order: z
    .number()
    .int()
    .optional()
    .meta({ description: 'Display order; defaults to position in the input array' }),
}

/** One ingredient line in a composite food item — points at another food (per-user or central). */
export const foodItemIngredientSchema = withIngredientAmount(z.object(foodItemIngredientFields)).meta({
  description: 'One ingredient of a composite food item',
  id: 'FoodItemIngredient',
})

export type FoodItemIngredient = z.infer<typeof foodItemIngredientSchema>
