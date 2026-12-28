import type {
  ImportRecipeIngredient,
  RecipeIngredients as MatchedLines,
  RecipeNumbers,
} from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { useQuery } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { fetchFoodItemDetailApi, matchRecipeIngredientsApi } from '../state/api'
import { messageOf } from '../utils/messageOf'
import { FoodItemAutocomplete } from './FoodItemAutocomplete'
import {
  amountHint,
  BASE_UNIT,
  countedText,
  importIngredients,
  type IngredientRow,
  isCounted,
  matchedNumbers,
  rowEnergy,
  rowsFromLines,
  withPicked,
  withReadFood,
  withSearch,
} from './recipeIngredientRows'
import './recipeIngredients.scss'

const PROBLEMS = {
  no_energy: 'This food has no energy value. Pick another or leave the line out.',
  unread: 'This food could not be read. Pick it again.',
} as const

export interface MatchedRecipe {
  /** Of a portion, or of the whole recipe when it does not say how many it makes. */
  numbers: RecipeNumbers
  ingredients: ImportRecipeIngredient[]
}

type ChangeRow = (change: (row: IngredientRow) => IngredientRow) => void

function RowAmount({ row, onChange }: { row: IngredientRow; onChange: ChangeRow }) {
  const { amount, food, line, unit } = row
  if (!food) return null
  return (
    <div class="recipe-ingredient-measure">
      <input
        type="number"
        min="0"
        step="any"
        class="recipe-ingredient-amount"
        aria-label={`Amount for ${line.line}`}
        placeholder={amountHint(line)}
        value={amount}
        onInput={(e) => {
          const text = (e.target as HTMLInputElement).value
          onChange((now) => ({ ...now, amount: text }))
        }}
      />
      <select
        class="recipe-ingredient-unit"
        aria-label={`Unit for ${line.line}`}
        value={unit}
        onChange={(e) => {
          const next = (e.target as HTMLSelectElement).value
          onChange((now) => ({ ...now, unit: next }))
        }}
      >
        <option value={BASE_UNIT}>{food.default_unit || 'base unit'}</option>
        {food.portions.map(({ id, label_unit }) => (
          <option key={id} value={id}>
            {label_unit}
          </option>
        ))}
      </select>
    </div>
  )
}

function IngredientItem({ row, onChange }: { row: IngredientRow; onChange: ChangeRow }) {
  const { left_out, line, problem, search } = row
  const energy = rowEnergy(row)

  const pick = async (item: { id: string; name: string }) => {
    onChange((now) => withPicked(now, item))
    const detail = await fetchFoodItemDetailApi(item.id).catch(() => undefined)
    onChange((now) => withReadFood(now, item.id, detail))
  }

  return (
    <li class={`recipe-ingredient ${left_out ? 'recipe-ingredient--left-out' : ''}`}>
      <span class="recipe-ingredient-text">{line.line}</span>
      {!left_out && (
        <span class="recipe-ingredient-energy">{energy !== undefined && `${energy.toFixed(0)} kcal`}</span>
      )}
      {!left_out && (
        <FoodItemAutocomplete
          class="recipe-ingredient-food"
          label={`Food for ${line.line}`}
          placeholder="Which food?"
          value={search}
          onChange={(text) => onChange((now) => withSearch(now, text))}
          onSelect={(item) => void pick(item)}
        />
      )}
      <button
        type="button"
        class="btn-secondary"
        aria-label={`${left_out ? 'Take back' : 'Leave out'} ${line.line}`}
        onClick={() => onChange((now) => ({ ...now, left_out: !left_out }))}
      >
        {left_out ? 'Take back' : 'Leave out'}
      </button>
      {!left_out && <RowAmount row={row} onChange={onChange} />}
      {!left_out && problem && (
        <p class="recipe-ingredient-problem" role="alert">
          {PROBLEMS[problem]}
        </p>
      )}
    </li>
  )
}

function IngredientRows({
  read,
  children,
}: {
  read: MatchedLines
  children: RecipeIngredientsProps['children']
}) {
  const [rows, setRows] = useState(() => rowsFromLines(read.lines))
  const numbers = matchedNumbers(rows, read)

  return (
    <>
      <ul class="recipe-ingredients">
        {rows.map((row, i) => (
          <IngredientItem
            key={i}
            row={row}
            onChange={(change) => setRows((now) => now.map((r, at) => (at === i ? change(r) : r)))}
          />
        ))}
      </ul>
      <p
        class={`recipe-ingredients-count ${rows.every(isCounted) ? '' : 'recipe-ingredients-count--missing'}`}
        role="status"
      >
        {countedText(rows)}
      </p>
      {children(numbers && { ingredients: importIngredients(rows), numbers })}
    </>
  )
}

interface RecipeIngredientsProps {
  url: string
  /** What follows the rows; without a recipe while none of them is counted. */
  children: (matched: MatchedRecipe | undefined) => ComponentChildren
}

/** A recipe's lines, each with the food it is, for the person to check. See docs/features/recipes.md. */
export function RecipeIngredients({ url, children }: RecipeIngredientsProps) {
  const { data, error, isFetching, refetch } = useQuery({
    // A food or a portion may be added before the recipe is opened again.
    gcTime: 0,
    queryFn: () => matchRecipeIngredientsApi(url),
    queryKey: ['recipeIngredients', url],
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: Infinity,
  })

  if (data) return <IngredientRows read={data}>{children}</IngredientRows>
  return (
    <>
      {error && !isFetching ? (
        <div class="recipe-ingredients-error">
          <p role="alert">{messageOf(error)}</p>
          <button type="button" class="btn-secondary" onClick={() => void refetch()}>
            Try again
          </button>
        </div>
      ) : (
        <p role="status">Reading the ingredients…</p>
      )}
      {children(undefined)}
    </>
  )
}
