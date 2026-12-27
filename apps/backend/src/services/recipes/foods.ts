import type { CentralDb } from '../central-db.ts'

import { cacheCompositeNutrients, createFoodItemsService, type FoodItemsService } from '../food-items.ts'

/** What a recipe needs of the person's own foods and the shared library. */
export interface RecipeFoods extends Pick<FoodItemsService, 'getById' | 'search'> {
  /** Writes the sums of a composite's ingredients to its row, once the ingredients are stored. */
  cacheNutrients: (user: string, foodItemId: string) => Promise<void>
}

export const recipeFoods = (centralDb: CentralDb): RecipeFoods => {
  const { getById, search } = createFoodItemsService(centralDb)
  return { cacheNutrients: (user, id) => cacheCompositeNutrients(user, centralDb, id), getById, search }
}
