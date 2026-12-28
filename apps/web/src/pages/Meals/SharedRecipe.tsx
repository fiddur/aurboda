import type { FoodItemDetail } from '@aurboda/api-spec'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { endOfDay, format, isValid, parseISO, startOfDay } from 'date-fns'
import { useLocation } from 'preact-iso'
import { useEffect, useState } from 'preact/hooks'

import type { RecipeMealRow } from '../../components/recipeAmount'

import { RecipeCard } from '../../components/RecipeCard'
import { fetchMeals, fetchUserSettings } from '../../state/api'
import { auth } from '../../state/auth'
import { loginReturningTo } from '../../utils/oidc'
import { recipeAddressFromText } from '../../utils/recipeAddress'
import { sharedRecipeAddress } from '../../utils/sharedRecipeAddress'
import { rememberAdded } from './addedNotice'
import { type AddedRow, appendToMeal, createMealWith, useLeftRef } from './addToMeal'
import { type FoodItemEdit, recipeItemToEdit } from './mealItems'
import {
  type MealTypeChoice,
  mealTypeChoices,
  mealTypeForTime,
  mealTypeLabel,
  newMealTime,
} from './mealTypes'
import './sharedRecipe.scss'

const messageOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : 'Something went wrong. Try again in a moment.'

interface ChosenMeal {
  /** yyyy-MM-dd, or empty while the field holds no whole date */
  day: string
  type: string
}

const hasDay = ({ day }: ChosenMeal): boolean => isValid(parseISO(day))

/** The id of the latest meal of the type on the day, or undefined when there is none. */
const findMealId = async ({ day, type }: ChosenMeal) => {
  const date = parseISO(day)
  const { meals } = await fetchMeals({
    date: day,
    end: endOfDay(date).toISOString(),
    start: startOfDay(date).toISOString(),
  })
  return meals
    .filter((meal) => meal.meal_type === type)
    .toSorted((a, b) => b.time.getTime() - a.time.getTime())
    .at(0)?.id
}

/** Stores the food on the chosen meal, then gives the page's place to the meal, which tells what was added. */
const useAddToChosenMeal = (meal: ChosenMeal, types: MealTypeChoice[]) => {
  const queryClient = useQueryClient()
  const { route } = useLocation()
  const leftRef = useLeftRef()

  const mutation = useMutation({
    mutationFn: async (item: FoodItemEdit): Promise<AddedRow | null> => {
      // The field can be emptied while the recipe is imported.
      if (!hasDay(meal)) throw new Error('Choose a date.')
      const existingId = await findMealId(meal)
      if (leftRef.current) return null
      if (existingId) return appendToMeal(queryClient, existingId, item, () => leftRef.current)
      const time = newMealTime(parseISO(meal.day), meal.type, types, new Date())
      return createMealWith(queryClient, meal.type, time, item)
    },
  })

  const add = (item: FoodItemEdit) =>
    mutation.mutate(item, {
      onSuccess: (row) => {
        if (row === null) return
        rememberAdded(row.mealId, row.index)
        route(`/meals/${row.mealId}`, true)
      },
    })

  return { add, error: mutation.error, item: mutation.variables, pending: mutation.isPending }
}

function MealChoice({
  meal,
  types,
  disabled,
  onChange,
}: {
  meal: ChosenMeal
  types: MealTypeChoice[]
  disabled: boolean
  onChange: (patch: Partial<ChosenMeal>) => void
}) {
  return (
    <div class="shared-recipe-meal">
      <label>
        Meal
        <select
          value={meal.type}
          disabled={disabled}
          onChange={(e) => onChange({ type: (e.target as HTMLSelectElement).value })}
        >
          {types.map(({ type }) => (
            <option key={type} value={type}>
              {mealTypeLabel(type)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Date
        <input
          type="date"
          required
          value={meal.day}
          disabled={disabled}
          onInput={(e) => onChange({ day: (e.target as HTMLInputElement).value })}
        />
        {!hasDay(meal) && (
          <span class="shared-recipe-error" role="alert">
            Choose a date
          </span>
        )}
      </label>
    </div>
  )
}

function RecipeForMeal({ url, types }: { url: string; types: MealTypeChoice[] }) {
  const queryClient = useQueryClient()
  const { route } = useLocation()
  const [meal, setMeal] = useState<ChosenMeal>(() => {
    const now = new Date()
    return { day: format(now, 'yyyy-MM-dd'), type: mealTypeForTime(now, types) }
  })
  const { add, error, item: tried, pending } = useAddToChosenMeal(meal, types)

  const handleRecipeAdd = (food: FoodItemDetail, row: RecipeMealRow) => {
    queryClient.setQueryData(['foodItem', food.id], food)
    void queryClient.invalidateQueries({ queryKey: ['foodItems'] })
    add(recipeItemToEdit({ name: food.name }, food, row))
  }

  return (
    <>
      <MealChoice
        meal={meal}
        types={types}
        disabled={pending}
        onChange={(patch) => setMeal((known) => ({ ...known, ...patch }))}
      />
      {!tried && (
        <RecipeCard
          inline
          url={url}
          mealLabel={mealTypeLabel(meal.type)}
          addDisabled={!hasDay(meal)}
          onAdd={handleRecipeAdd}
          onClose={() => route('/meals')}
        />
      )}
      {pending && <p role="status">Adding…</p>}
      {error && tried && (
        <p class="shared-recipe-error" role="alert">
          {tried.name} was not added. {messageOf(error)}{' '}
          <button type="button" class="btn-secondary" disabled={!hasDay(meal)} onClick={() => add(tried)}>
            Try again
          </button>
        </p>
      )}
    </>
  )
}

function SharedAddress({ url }: { url: string }) {
  const { data: settings, isLoading } = useQuery({ queryFn: fetchUserSettings, queryKey: ['userSettings'] })
  if (isLoading) return <p role="status">Loading…</p>
  return <RecipeForMeal key={url} url={url} types={mealTypeChoices(settings?.meal_slots)} />
}

function PasteAddress() {
  const { route } = useLocation()
  const [text, setText] = useState('')
  const [refused, setRefused] = useState(false)

  const handleSubmit = (e: Event) => {
    e.preventDefault()
    const url = recipeAddressFromText(text)?.url ?? sharedRecipeAddress({ text })
    if (url) route(`/meals/share?url=${encodeURIComponent(url)}`, true)
    else setRefused(true)
  }

  return (
    <form class="shared-recipe-paste" onSubmit={handleSubmit}>
      <p>Nothing that was shared looks like a web address.</p>
      <label>
        Address of the recipe
        <input
          type="text"
          inputMode="url"
          autocomplete="off"
          placeholder="https://"
          value={text}
          onInput={(e) => {
            setText((e.target as HTMLInputElement).value)
            setRefused(false)
          }}
        />
      </label>
      {refused && (
        <p class="shared-recipe-error" role="alert">
          That is not a web address.
        </p>
      )}
      <button type="submit" class="btn-primary" disabled={!text.trim()}>
        Get the recipe
      </button>
    </form>
  )
}

function SignedOut() {
  const { route } = useLocation()
  useEffect(() => route(loginReturningTo(window.location), true), [])
  return null
}

/** `/meals/share?url=…&text=…&title=…`: where a page shared to Aurboda lands. See docs/features/recipes.md. */
export function SharedRecipe() {
  const { query } = useLocation()
  if (!auth.value.token) return <SignedOut />
  const url = sharedRecipeAddress(query)
  return (
    <div class="page page--narrow shared-recipe">
      <h1>Add a recipe to a meal</h1>
      {url ? <SharedAddress url={url} /> : <PasteAddress />}
    </div>
  )
}
