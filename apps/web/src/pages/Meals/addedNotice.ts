const KEY = 'mealAdded'

/** The add page is told so when the meal's page opened it, and the meal is then the entry before it. */
export const FROM_MEAL = 'from=meal'

/** Leaves word for the meal's page that the row at `index` was added just now. */
export const rememberAdded = (mealId: string, index: number): void => {
  sessionStorage.setItem(KEY, JSON.stringify({ index, mealId }))
}

/** The position left for this meal, once: a reload does not tell it again. */
export const takeAdded = (mealId: string): number | null => {
  const left = sessionStorage.getItem(KEY)
  if (left === null) return null
  sessionStorage.removeItem(KEY)
  try {
    const { index, mealId: forMeal } = JSON.parse(left) as { index?: unknown; mealId?: unknown }
    return forMeal === mealId && Number.isInteger(index) ? (index as number) : null
  } catch {
    return null
  }
}

/**
 * Back to the meal from its add page. From the meal that is one step back, so the meal is not in the
 * history twice; opened by its own address, the add page gives its place to the meal.
 */
export const returnToMeal = (
  mealId: string,
  cameFromMeal: boolean,
  route: (url: string, replace?: boolean) => void,
) => {
  if (cameFromMeal && history.length > 1) history.back()
  else route(`/meals/${mealId}`, true)
}
