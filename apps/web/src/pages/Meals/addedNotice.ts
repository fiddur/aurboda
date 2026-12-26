const KEY = 'mealAdded'

type Navigate = (url: string, replace?: boolean) => void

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

/** From the meal's page to its add page, marking the history entry as having the meal before it. */
export const openAddPage = (mealId: string, route: Navigate): void => {
  route(`/meals/${mealId}/add`)
  history.replaceState({ ...history.state, fromMeal: mealId }, '')
}

/**
 * Back to the meal from its add page. From the meal that is one step back, so the meal is not in the
 * history twice; opened by its own address, the add page gives its place to the meal.
 */
export const returnToMeal = (mealId: string, route: Navigate): void => {
  if (history.state?.fromMeal === mealId) history.back()
  else route(`/meals/${mealId}`, true)
}
