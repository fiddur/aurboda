import type { FoodItemDetail, RecentRecipe } from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useRoute } from 'preact-iso'
import { useEffect, useRef, useState } from 'preact/hooks'

import type { RecipeMealRow } from '../../components/recipeAmount'

import { AtLeast } from '../../components/AtLeast'
import { ScanBarcodeButton } from '../../components/BarcodeScanner'
import { RecipeCard } from '../../components/RecipeCard'
import { searchResultNote } from '../../components/recipeSites'
import { SignInAgainLink } from '../../components/SignInAgainLink'
import { useFoodSearch } from '../../components/useFoodSearch'
import {
  addFoodItemApi,
  fetchFoodItemDetailApi,
  fetchFrequentFoodItemsApi,
  fetchMeal,
  fetchRecentRecipesApi,
  findFoodByBarcodeApi,
} from '../../state/api'
import { useHeldPage } from '../../state/page-hold'
import { usePageTitle } from '../../utils/pageTitle'
import { rememberAdded, returnToMeal } from './addedNotice'
import './addFood.scss'
import { appendToMeal, useLeftRef } from './addToMeal'
import { FoodAmountFields, FoodMacros } from './FoodAmount'
import { defaultAmountPatch, type FoodItemEdit, pickedFoodToEdit, recipeItemToEdit } from './mealItems'
import { mealLabelOf, mealTypeLabel } from './mealTypes'

interface PickedFood {
  id: string
  name: string
}

const createFood = (name: string) => addFoodItemApi({ name })

const messageOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : 'Something went wrong. Try again in a moment.'

function Row({
  note,
  picture,
  onClick,
  children,
}: {
  note?: ComponentChildren
  picture?: string
  onClick: () => void
  children: ComponentChildren
}) {
  return (
    <li>
      <button type="button" class="add-food-row" onClick={onClick}>
        <RecipePicture url={picture} />
        <span class="add-food-row-text">
          <span>{children}</span>
          {note && <span class="add-food-row-note">{note}</span>}
        </span>
      </button>
    </li>
  )
}

function SearchResults({
  search,
  onPick,
  onPickRecipe,
}: {
  search: ReturnType<typeof useFoodSearch>
  onPick: (food: PickedFood) => void
  onPickRecipe: (url: string) => void
}) {
  const [createError, setCreateError] = useState<string | null>(null)
  const { barcodeLookup, create, creating, recipe, searched, showCreate, siteGroups, suggestions, trimmed } =
    search
  const { barcode } = barcodeLookup

  useEffect(() => setCreateError(null), [trimmed])

  const pickCreated = async () => {
    setCreateError(null)
    try {
      const food = await create()
      if (food) onPick(food)
    } catch (error) {
      setCreateError(messageOf(error))
    }
  }
  const pickBarcode = async () => {
    const food = await barcodeLookup.lookup()
    if (food) onPick(food)
  }

  return (
    <>
      <ul class="add-food-list">
        {suggestions.map((food) => (
          <Row
            key={food.id}
            note={food.calories === undefined ? '(no data)' : `${Math.round(food.calories)} kcal`}
            onClick={() => onPick(food)}
          >
            {food.name}
          </Row>
        ))}
      </ul>
      {siteGroups.map(({ failure, results, site, status }) => (
        <section key={site.id}>
          {failure ? <p class="add-food-site-failed">{failure}</p> : <h2>{site.name}</h2>}
          {status === 'needs_sign_in' && (
            <p class="add-food-sites-link">
              <SignInAgainLink />
            </p>
          )}
          <ul class="add-food-list">
            {results.map((result) => (
              <Row
                key={result.url}
                picture={result.image_url}
                note={searchResultNote(result)}
                onClick={() => onPickRecipe(result.url)}
              >
                {result.title}
              </Row>
            ))}
          </ul>
        </section>
      ))}
      <ul class="add-food-list">
        {barcode && (
          <Row onClick={() => void pickBarcode()}>
            {barcodeLookup.lookingUp
              ? `Looking up barcode ${barcode} at Open Food Facts…`
              : `Look up barcode ${barcode} at Open Food Facts`}
          </Row>
        )}
        {recipe && <Row onClick={() => onPickRecipe(recipe.url)}>Get the recipe from {recipe.host}</Row>}
        {showCreate && searched && (
          <Row onClick={() => void pickCreated()}>
            {creating ? 'Creating…' : <>+ Create &ldquo;{trimmed}&rdquo;</>}
          </Row>
        )}
      </ul>
      {(barcodeLookup.error ?? createError) && (
        <p class="add-food-error" role="alert">
          {barcodeLookup.error ?? createError}
        </p>
      )}
    </>
  )
}

function RecipePicture({ url }: { url: string | undefined }) {
  const [broken, setBroken] = useState(false)
  if (!url?.startsWith('https://') || broken) return null
  return (
    <img
      class="add-food-picture"
      src={url}
      alt=""
      loading="lazy"
      referrerpolicy="no-referrer"
      onError={() => setBroken(true)}
    />
  )
}

const servedAs = ({ default_quantity = 1, default_unit = 'portion' }: RecentRecipe): string =>
  default_quantity === 1 ? default_unit : `${default_quantity} ${default_unit}`

function RecentRecipes({ onPick }: { onPick: (food: PickedFood) => void }) {
  const { data: recipes = [] } = useQuery({
    queryFn: () => fetchRecentRecipesApi(),
    queryKey: ['recentRecipes'],
  })
  if (recipes.length === 0) return null
  return (
    <section>
      <h2>Recent recipes</h2>
      <ul class="add-food-list">
        {recipes.map((recipe) => (
          <li key={recipe.food_item_id}>
            <button
              type="button"
              class="add-food-row"
              onClick={() => onPick({ id: recipe.food_item_id, name: recipe.name })}
            >
              <RecipePicture url={recipe.image_url} />
              <span class="add-food-row-text">
                <span>{recipe.name}</span>
                <span class="add-food-row-note">
                  {recipe.host}
                  {recipe.calories !== undefined && (
                    <>
                      {' · '}
                      <AtLeast
                        field="calories"
                        minimumFields={recipe.calories_is_minimum ? ['calories'] : []}
                      />
                      {Math.round(recipe.calories)} kcal per {servedAs(recipe)}
                    </>
                  )}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

function FrequentFoods({ mealType, onPick }: { mealType: string; onPick: (food: PickedFood) => void }) {
  const { data: foods = [] } = useQuery({
    queryFn: () => fetchFrequentFoodItemsApi({ limit: 8, meal_type: mealType }),
    queryKey: ['frequentFoodItems', mealType],
  })
  if (foods.length === 0) return null
  return (
    <section>
      <h2>Often in {mealTypeLabel(mealType)}</h2>
      <div class="add-food-chips">
        {foods.map((food) => (
          <button
            key={food.food_item_id}
            type="button"
            class="add-food-chip"
            onClick={() => onPick({ id: food.food_item_id, name: food.name })}
          >
            {food.name}
          </button>
        ))}
      </div>
    </section>
  )
}

function AmountForm({
  food,
  label,
  pending,
  onAdd,
}: {
  food: FoodItemDetail
  label: string
  pending: boolean
  onAdd: (item: FoodItemEdit) => void
}) {
  const [item, setItem] = useState<FoodItemEdit>(() => ({
    ...pickedFoodToEdit({ name: food.name }, food),
    ...defaultAmountPatch(food),
  }))
  const amount = item.food_item_portion_id ? item.portion_count : item.quantity

  return (
    <>
      <div class="add-food-amount">
        <FoodAmountFields
          item={item}
          detail={food}
          onUpdate={(patch) => setItem((known) => ({ ...known, ...patch }))}
        />
      </div>
      <p class="add-food-macros">
        <FoodMacros item={item} detail={food} />
      </p>
      <button
        type="button"
        class="btn-primary"
        disabled={pending || !(amount !== undefined && amount > 0)}
        onClick={() => onAdd(item)}
      >
        {pending ? 'Adding…' : `Add to ${label}`}
      </button>
    </>
  )
}

function AmountPanel({
  picked,
  label,
  pending,
  onAdd,
  onClose,
}: {
  picked: PickedFood
  label: string
  pending: boolean
  onAdd: (item: FoodItemEdit) => void
  onClose: () => void
}) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  const { data: food, error } = useQuery({
    queryFn: () => fetchFoodItemDetailApi(picked.id),
    queryKey: ['foodItem', picked.id],
  })

  useEffect(() => headingRef.current?.focus(), [])

  return (
    <section class="add-food-panel">
      <h2 ref={headingRef} tabIndex={-1}>
        {food?.name ?? picked.name}
      </h2>
      {food && <AmountForm food={food} label={label} pending={pending} onAdd={onAdd} />}
      {!food && !error && <p role="status">Loading…</p>}
      {!food && error && (
        <p class="add-food-error" role="alert">
          {messageOf(error)}
        </p>
      )}
      <button type="button" class="btn-secondary" onClick={onClose}>
        Choose another food
      </button>
    </section>
  )
}

/** Stores the food on the meal, then goes to the meal, which tells what was added. */
const useAddToMeal = (mealId: string) => {
  const queryClient = useQueryClient()
  const { route } = useLocation()
  const leftRef = useLeftRef()

  const mutation = useMutation({
    mutationFn: (item: FoodItemEdit) => appendToMeal(queryClient, mealId, item, () => leftRef.current),
  })

  // A callback given to `mutate` is dropped when the page closes, so it does not navigate later.
  const add = (item: FoodItemEdit) =>
    mutation.mutate(item, {
      onSuccess: (row) => {
        if (row === null) return
        rememberAdded(mealId, row.index)
        returnToMeal(mealId, route)
      },
    })

  return { add, error: mutation.error, item: mutation.variables, pending: mutation.isPending }
}

function AddFoodToMeal({ mealId, label, mealType }: { mealId: string; label: string; mealType?: string }) {
  const queryClient = useQueryClient()
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<PickedFood | null>(null)
  const [recipeUrl, setRecipeUrl] = useState<string | null>(null)
  useHeldPage(picked !== null || recipeUrl !== null)
  const fieldRef = useRef<HTMLInputElement>(null)
  const { add, error, item: tried, pending } = useAddToMeal(mealId)
  const search = useFoodSearch({
    active: true,
    onCreate: createFood,
    onLookupBarcode: findFoodByBarcodeApi,
    takesRecipes: true,
    text,
  })

  useEffect(() => fieldRef.current?.focus(), [])

  const changeText = (next: string) => {
    setText(next)
    setPicked(null)
  }

  const handleScan = async (code: string) => {
    changeText(code)
    const food = await search.barcodeLookup.lookup(code)
    if (food) setPicked(food)
  }

  const pasteAddress = async () => {
    const pasted = await navigator.clipboard?.readText?.().catch(() => '')
    if (pasted?.trim()) changeText(pasted.trim())
    else fieldRef.current?.focus()
  }

  const handleRecipeAdd = (food: FoodItemDetail, row: RecipeMealRow) => {
    queryClient.setQueryData(['foodItem', food.id], food)
    void queryClient.invalidateQueries({ queryKey: ['foodItems'] })
    setRecipeUrl(null)
    add(recipeItemToEdit({ name: food.name }, food, row))
  }

  const closeRecipe = (reason: 'closed' | 'unread') => {
    setRecipeUrl(null)
    // Text that is no address found the recipe at a site, and may find another.
    if (reason === 'closed' && search.recipe) setText('')
  }

  return (
    <>
      <h1>Add to {label}</h1>
      <input
        ref={fieldRef}
        type="search"
        class="add-food-search"
        aria-label="Search foods or paste a recipe address"
        placeholder="Search foods or paste a recipe address"
        value={text}
        onInput={(e) => changeText((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') search.searchSitesNow()
        }}
      />
      {error && tried && (
        <p class="add-food-error" role="alert">
          {tried.name} was not added. {messageOf(error)}{' '}
          <button type="button" class="btn-secondary" onClick={() => add(tried)}>
            Try again
          </button>
        </p>
      )}
      {pending && !picked && <p role="status">Adding…</p>}
      {picked ? (
        <AmountPanel
          key={picked.id}
          picked={picked}
          label={label}
          pending={pending}
          onAdd={add}
          onClose={() => setPicked(null)}
        />
      ) : (
        <>
          {search.trimmed !== '' && (
            <SearchResults search={search} onPick={setPicked} onPickRecipe={setRecipeUrl} />
          )}
          <div class="add-food-actions">
            <ScanBarcodeButton
              variant="text"
              label="Scan barcode"
              class="btn-secondary"
              onCode={(code) => void handleScan(code)}
            />
            <button type="button" class="btn-secondary" onClick={() => void pasteAddress()}>
              Paste a recipe address
            </button>
          </div>
          <p class="add-food-sites-link">
            <a href="/recipe-sites">Recipe sites</a>
          </p>
          {search.trimmed === '' && (
            <>
              <RecentRecipes onPick={setPicked} />
              {mealType && <FrequentFoods mealType={mealType} onPick={setPicked} />}
            </>
          )}
        </>
      )}
      {recipeUrl && (
        <RecipeCard url={recipeUrl} mealLabel={label} onAdd={handleRecipeAdd} onClose={closeRecipe} />
      )}
    </>
  )
}

/** Adding a food to a meal on a phone. Wide screens add a row on the meal's page instead. */
export function AddFood() {
  const { params } = useRoute()
  const { route } = useLocation()
  const id = params.id
  const { data: meal, isLoading } = useQuery({ queryFn: () => fetchMeal(id), queryKey: ['meal', id] })
  const label = mealLabelOf(meal?.name, meal?.meal_type)
  usePageTitle(meal ? label : undefined)

  return (
    <div class="page page--narrow add-food">
      <a
        href={`/meals/${id}`}
        class="add-food-back"
        onClick={(e) => {
          if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
          e.preventDefault()
          // The router listens on the window and ignores preventDefault.
          e.stopPropagation()
          returnToMeal(id, route)
        }}
      >
        ‹ {meal ? label : 'Back'}
      </a>
      {isLoading && <p role="status">Loading…</p>}
      {!isLoading && !meal && <p>Meal not found.</p>}
      {meal && <AddFoodToMeal key={id} mealId={id} label={label} mealType={meal.meal_type} />}
    </div>
  )
}
