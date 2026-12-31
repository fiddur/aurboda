import type { QueryClient } from '@tanstack/react-query'

import { useEffect, useRef } from 'preact/hooks'

import type { FoodItemEdit } from './mealItems'

import { addMealApi, fetchMeal, updateMealApi } from '../../state/api'
import { newId } from '../../utils/uuid'
import { editItemsToBody, mealItemsPlusOne } from './mealItems'

/** Where the food was added: the meal and the row's position in it. */
export interface AddedRow {
  mealId: string
  index: number
}

/** True once the page is closed, for work that goes on after it. */
export const useLeftRef = () => {
  const leftRef = useRef(false)
  useEffect(() => {
    leftRef.current = false
    return () => {
      leftRef.current = true
    }
  }, [])
  return leftRef
}

const refreshFoodLists = (queryClient: QueryClient): void => {
  for (const key of ['meals', 'mealsPeriodSummary', 'recentRecipes', 'frequentFoodItems']) {
    void queryClient.invalidateQueries({ queryKey: [key] })
  }
}

/** Appends the food to the meal as it is stored by now. Null, and nothing added, when the person left meanwhile. */
export const appendToMeal = async (
  queryClient: QueryClient,
  mealId: string,
  item: FoodItemEdit,
  hasLeft: () => boolean,
): Promise<AddedRow | null> => {
  const current = await fetchMeal(mealId)
  if (hasLeft()) return null
  const food_items = mealItemsPlusOne(current.food_items, item)
  const saved = await updateMealApi(mealId, { food_items }, { replaces_knowingly: true })
  await queryClient.cancelQueries({ queryKey: ['meal', mealId] })
  queryClient.setQueryData(['meal', mealId], { ...saved, journal_entries: current.journal_entries })
  refreshFoodLists(queryClient)
  return { index: food_items.length - 1, mealId }
}

/** Logs a new meal that holds only this food. */
export const createMealWith = async (
  queryClient: QueryClient,
  mealType: string,
  time: Date,
  item: FoodItemEdit,
): Promise<AddedRow> => {
  const mealId = newId()
  await addMealApi({
    food_items: editItemsToBody([item]),
    id: mealId,
    meal_type: mealType,
    source: 'manual',
    time: time.toISOString(),
  })
  refreshFoodLists(queryClient)
  return { index: 0, mealId }
}
