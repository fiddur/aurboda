import type { FoodItemDetail as ApiFoodItemDetail, UpdateMealBody } from '@aurboda/api-spec'

import { NUTRIENT_FIELDS } from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { format } from 'date-fns'
import { useLocation, useRoute } from 'preact-iso'
import { useEffect, useRef, useState } from 'preact/hooks'

import type { RecipeMealRow } from '../../components/recipeAmount'
import type { PageVisit } from '../../state/page-renewal'

import { AtLeast } from '../../components/AtLeast'
import { ConfirmButton } from '../../components/ConfirmButton'
import { FoodItemAutocomplete } from '../../components/FoodItemAutocomplete'
import { RecipeCard } from '../../components/RecipeCard'
import { PHONE_QUERY, useMediaQuery } from '../../components/useMediaQuery'
import {
  addFoodItemApi,
  deleteMealApi,
  fetchFoodItemDetailApi,
  fetchMeal,
  fetchSensitivityFlags,
  findFoodByBarcodeApi,
  type FoodItemEntity,
  updateMealApi,
} from '../../state/api'
import { pageRenewal } from '../../state/kept'
import { useHeldPage } from '../../state/page-hold'
import { createDebouncedFlusher } from '../../utils/debouncedFlusher'
import { usePageTitle } from '../../utils/pageTitle'
import { recipeAddressFromText } from '../../utils/recipeAddress'
import { LocationInfo, MEAL_LOCATION_WINDOW_MS } from '../EntityDetail/LocationInfo'
import { NotesSection } from '../EntityDetail/NotesSection'
import { JournalEntryRefs } from '../Journal/JournalEntryRefs'
import { openAddPage, takeAdded } from './addedNotice'
import { useLeftRef } from './addToMeal'
import { FoodAmountFields, FoodMacros, MACRO_FIELDS, type MacroField } from './FoodAmount'
import './MealDetail.css'
import {
  defaultAmountPatch,
  editItemsToBody,
  type FoodItemEdit,
  lacksPortionCount,
  mealItemsToEdit,
  nameAfterRecipeClose,
  pickedFoodToEdit,
  portionToSnapshot,
  recipeItemToEdit,
  withSavedMinimumFields,
} from './mealItems'
import {
  DEFAULT_CUSTOM_TYPE,
  MEAL_TYPES,
  mealLabelOf,
  mealTypeLabel,
  resolveMealTypeChange,
} from './mealTypes'
import { RecipeSiteOffer } from './RecipeSiteOffer'

function MealTypeEditor({
  value,
  onChange,
  onCustomCommit,
}: {
  value: string
  onChange: (v: string) => void
  /**
   * Called on blur of the custom-type text input — gives the parent a
   * chance to debounce keystroke saves and only persist the final value.
   */
  onCustomCommit?: (v: string) => void
}) {
  const isCustom = !(MEAL_TYPES as readonly string[]).includes(value)
  return (
    <div class="type-editor">
      <select
        value={isCustom ? '__custom' : value}
        onChange={(e) => {
          const next = resolveMealTypeChange(value, (e.target as HTMLSelectElement).value)
          if (next !== null) onChange(next)
        }}
      >
        {MEAL_TYPES.map((t) => (
          <option key={t} value={t}>
            {mealTypeLabel(t)}
          </option>
        ))}
        <option value="__custom">Other...</option>
      </select>
      {isCustom && (
        <input
          type="text"
          value={value}
          placeholder="Custom type"
          onInput={(e) => onChange((e.target as HTMLInputElement).value)}
          onBlur={(e) => onCustomCommit?.((e.target as HTMLInputElement).value)}
        />
      )}
    </div>
  )
}

type MacroValues = Partial<Record<MacroField, number | null | undefined>>

function MacrosEditor({
  values,
  onChange,
  onCommit,
}: {
  values: MacroValues
  onChange: (field: MacroField, value: number | null) => void
  onCommit: (field: MacroField, value: number | null) => void
}) {
  const parseNum = (v: string) => (v === '' ? null : parseFloat(v))
  return (
    <div class="macros-grid">
      {MACRO_FIELDS.map((field) => (
        <label key={field} class="macro-input">
          <span>{field === 'calories' ? 'kcal' : `${field} (g)`}</span>
          <input
            type="number"
            step="0.1"
            value={values[field] ?? ''}
            onInput={(e) => onChange(field, parseNum((e.target as HTMLInputElement).value))}
            onBlur={(e) => onCommit(field, parseNum((e.target as HTMLInputElement).value))}
          />
        </label>
      ))}
    </div>
  )
}

function MealFlagsEditor({
  selected,
  areas,
  onChange,
}: {
  selected: string[]
  areas: string[]
  onChange: (flags: string[]) => void
}) {
  if (areas.length === 0) return null
  return (
    <div class="flags-editor">
      {areas.map((area) => (
        <label key={area} class="flag-check">
          <input
            type="checkbox"
            checked={selected.includes(area)}
            onChange={() => {
              const next = selected.includes(area) ? selected.filter((s) => s !== area) : [...selected, area]
              onChange(next)
            }}
          />
          {area}
        </label>
      ))}
    </div>
  )
}

/**
 * Once the food's detail arrives, do two things (each at most once per food
 * id):
 *
 *   1. If the row is already pinned to a portion (e.g. editing an existing
 *      meal that was logged with `food_item_portion_id`), backfill the
 *      `portion` snapshot from detail.portions — the meal response doesn't
 *      include label_unit/base_equivalent, so without this backfill the row
 *      would render via the legacy quantity+unit path even though saves still
 *      go through the portion path.
 *   2. Otherwise (fresh row) apply the food's effective default amount: the
 *      default unit (portion or base) prefilled to the default quantity.
 */
const useAutoDefaultPortion = (
  item: FoodItemEdit,
  detail: ApiFoodItemDetail | undefined,
  apply: (patch: Partial<FoodItemEdit>) => void,
): void => {
  const lastAppliedFoodId = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!detail || !item.food_item_id) return
    if (lastAppliedFoodId.current === item.food_item_id) return
    lastAppliedFoodId.current = item.food_item_id
    if (item.food_item_portion_id) {
      // Already pinned. Backfill the snapshot if we're missing it (loading
      // an existing meal). If the portion id no longer resolves (deleted
      // since logging), leave the row alone — the user will see legacy
      // qty/unit and can re-pick.
      if (item.portion) return
      const p = detail.portions?.find((pp) => pp.id === item.food_item_portion_id)
      if (!p) return
      apply({
        minimum_fields: detail.minimum_fields ?? [],
        portion: portionToSnapshot(p),
        portion_count: item.portion_count ?? 1,
        // `ref` holds the per-entry snapshot (already scaled, and quantity = the
        // entered count), not the values per default_quantity that
        // scaleNutrient's portion path requires.
        ref: {
          calories: detail.calories,
          carbs: detail.carbs,
          fat: detail.fat,
          fiber: detail.fiber,
          protein: detail.protein,
          quantity: detail.default_quantity,
        },
      })
      return
    }
    // Auto-default only applies to rows added THIS session (`_isNew`).
    // Without this gate we'd silently re-encode legacy server-loaded rows
    // (e.g. "50 g chocolate") on meal open, overwriting the recorded amount.
    if (!item._isNew) return
    const patch = defaultAmountPatch(detail)
    if (patch) apply(patch)
  }, [detail?.id, item.food_item_id])
}

function FoodItemRow({
  item,
  index,
  mealLabel,
  onChange,
  onRecipeAdded,
  onRemove,
  autoFocus,
}: {
  item: FoodItemEdit
  index: number
  mealLabel: string
  onChange: (index: number, item: FoodItemEdit) => void
  onRecipeAdded: (foodItemId: string) => void
  onRemove: (index: number) => void
  autoFocus?: boolean
}) {
  const queryClient = useQueryClient()
  const [recipeUrl, setRecipeUrl] = useState<string | null>(null)
  const update = (patch: Partial<FoodItemEdit>) => onChange(index, { ...item, ...patch })

  // Detail (incl. portions + effective_default_portion_id) is cached by
  // react-query keyed on food_item_id; re-renders don't re-fetch.
  const { data: detail } = useQuery({
    enabled: !!item.food_item_id,
    queryFn: () => fetchFoodItemDetailApi(item.food_item_id!),
    queryKey: ['foodItem', item.food_item_id],
  })

  useAutoDefaultPortion(item, detail, update)

  const hasMacros = MACRO_FIELDS.some((field) => typeof item.ref?.[field] === 'number')

  const handleFoodPick = (food: FoodItemEntity) => onChange(index, pickedFoodToEdit(item, food))

  const closeRecipe = (reason: 'closed' | 'unread') => {
    setRecipeUrl(null)
    const name = nameAfterRecipeClose(reason, item.food_item_id, detail)
    // Text that is no address found the recipe at a site, and may find another.
    if (name === undefined || (name === '' && !recipeAddressFromText(item.name))) return
    update({ name })
  }

  const handleRecipeAdd = (food: ApiFoodItemDetail, row: RecipeMealRow) => {
    queryClient.setQueryData(['foodItem', food.id], food)
    void queryClient.invalidateQueries({ queryKey: ['foodItems'] })
    onChange(index, recipeItemToEdit(item, food, row))
    onRecipeAdded(food.id)
    setRecipeUrl(null)
  }

  return (
    <div class="food-item-edit-row">
      <div class="food-row-top">
        <FoodItemAutocomplete
          value={item.name}
          autoFocus={autoFocus}
          onChange={(name) => update({ name })}
          onSelect={handleFoodPick}
          onCreate={(name) => addFoodItemApi({ name })}
          onLookupBarcode={findFoodByBarcodeApi}
          onPickRecipe={setRecipeUrl}
        />
        <FoodAmountFields item={item} detail={detail} onUpdate={update} />
        <button type="button" class="btn-danger-small" onClick={() => onRemove(index)}>
          &times;
        </button>
      </div>
      {(hasMacros || item.food_item_id) && (
        <div class="food-row-macros-display">
          <FoodMacros item={item} detail={detail} />
          {item.food_item_id && (
            <a class="food-row-item-link" href={`/food-items/${item.food_item_id}`}>
              item details
            </a>
          )}
        </div>
      )}
      {recipeUrl && (
        <RecipeCard url={recipeUrl} mealLabel={mealLabel} onAdd={handleRecipeAdd} onClose={closeRecipe} />
      )}
    </div>
  )
}

interface AddPageLink {
  href: string
  /** Why the page was not opened. */
  error: string | null
  onClick: (e: MouseEvent) => void
}

function FoodItemsEditor({
  items,
  mealLabel,
  addPage,
  onChange,
  onRecipeAdded,
}: {
  items: FoodItemEdit[]
  mealLabel: string
  addPage: AddPageLink
  onChange: (items: FoodItemEdit[]) => void
  onRecipeAdded: (foodItemId: string) => void
}) {
  const isPhone = useMediaQuery(PHONE_QUERY)
  const [autoFocusIndex, setAutoFocusIndex] = useState<number | null>(null)

  const handleChange = (index: number, item: FoodItemEdit) => {
    const next = [...items]
    next[index] = item
    onChange(next)
  }
  const handleRemove = (index: number) => onChange(items.filter((_, i) => i !== index))
  const handleAdd = () => {
    setAutoFocusIndex(items.length)
    // _isNew flags this row as added this session so useAutoDefaultPortion
    // can adopt the food's effective default portion on pick. Rows loaded
    // from the server via mealItemsToEdit don't carry the flag and are
    // never silently re-encoded by the auto-default branch.
    onChange([...items, { name: '', _isNew: true }])
  }

  return (
    <div class="food-items-editor">
      {items.map((item, i) => (
        <FoodItemRow
          key={i}
          item={item}
          index={i}
          mealLabel={mealLabel}
          onChange={handleChange}
          onRecipeAdded={onRecipeAdded}
          onRemove={handleRemove}
          autoFocus={i === autoFocusIndex}
        />
      ))}
      {isPhone ? (
        <a class="btn-secondary btn-add-item" href={addPage.href} onClick={addPage.onClick}>
          + Add food item
        </a>
      ) : (
        <button type="button" class="btn-secondary btn-add-item" onClick={handleAdd}>
          + Add food item
        </button>
      )}
      {addPage.error && (
        <p class="food-items-error" role="alert">
          {addPage.error}
        </p>
      )}
    </div>
  )
}

const NUTRIENT_CATEGORIES = [
  { key: 'macro', label: 'Macros' },
  { key: 'extended_macro', label: 'Extended' },
  { key: 'fat_breakdown', label: 'Fats' },
  { key: 'vitamin', label: 'Vitamins' },
  { key: 'mineral', label: 'Minerals' },
  { key: 'amino_acid', label: 'Amino Acids' },
  { key: 'other', label: 'Other' },
] as const

function NutrientBreakdown({
  nutrients,
  minimumFields,
}: {
  nutrients: Record<string, number>
  minimumFields: string[] | undefined
}) {
  const [collapsed, setCollapsed] = useState(true)

  return (
    <div class="nutrient-breakdown">
      {/* Toggle only visible on narrow screens (hidden via CSS on wide) */}
      <button type="button" class="nutrient-toggle" onClick={() => setCollapsed(!collapsed)}>
        {collapsed ? '▸' : '▾'} Nutrients ({Object.keys(nutrients).length})
      </button>
      <div class={`nutrient-groups ${collapsed ? 'collapsed-mobile' : ''}`}>
        {NUTRIENT_CATEGORIES.map(({ key, label }) => {
          const fields = NUTRIENT_FIELDS.filter((f) => f.category === key && nutrients[f.name] !== undefined)
          if (fields.length === 0) return null
          return (
            <div key={key} class="nutrient-group">
              <h4>{label}</h4>
              {fields.map((f) => (
                <div key={f.name} class="nutrient-line">
                  <span>{f.label}</span>
                  <span>
                    <AtLeast field={f.name} minimumFields={minimumFields} />
                    {nutrients[f.name].toFixed(1)} {f.unit}
                  </span>
                </div>
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function SaveIndicator({
  isPending,
  showSaved,
  error,
}: {
  isPending: boolean
  showSaved: boolean
  error: string | null
}) {
  if (error) return <span class="save-status save-error">⚠ {error}</span>
  if (isPending) return <span class="save-status save-pending">Saving…</span>
  if (showSaved) return <span class="save-status save-ok">Saved ✓</span>
  return null
}

function AddedNotice({ name, meal, onUndo }: { name: string; meal: string; onUndo: () => void }) {
  return (
    <div class="meal-added-notice" role="status">
      <span>
        {name} added to {meal}.
      </span>
      <button type="button" class="btn-secondary" onClick={onUndo}>
        Undo
      </button>
    </div>
  )
}

const FOOD_ITEM_DEBOUNCE_MS = 600

const fieldsOf = (body: UpdateMealBody, keep: (field: string) => boolean): UpdateMealBody =>
  Object.fromEntries(Object.entries(body).filter(([field]) => keep(field)))

type MealWithEntries = Awaited<ReturnType<typeof fetchMeal>>

const serializedItems = (stored: MealWithEntries['food_items']): string =>
  JSON.stringify(
    (stored ?? []).map(({ food_item_id, food_item_portion_id, name, portion_count, quantity, unit }) => [
      food_item_id,
      food_item_portion_id,
      name,
      portion_count,
      quantity,
      unit,
    ]),
  )

// eslint-disable-next-line complexity -- detail page with many independently auto-saved fields
export function MealDetail() {
  const { params } = useRoute()
  const { route } = useLocation()
  const queryClient = useQueryClient()
  const id = params.id

  const { data: meal, isLoading } = useQuery({
    queryFn: () => fetchMeal(id),
    queryKey: ['meal', id],
  })

  const { data: sensitivityFlags = [] } = useQuery({
    queryFn: fetchSensitivityFlags,
    queryKey: ['sensitivityFlags'],
  })

  // Local input state — synced from `meal` on load and after each save.
  const [name, setName] = useState('')
  const [timeStr, setTimeStr] = useState('')
  const [notes, setNotes] = useState('')
  const [mealType, setMealType] = useState('lunch')
  const [items, setItems] = useState<FoodItemEdit[]>([])
  const [flags, setFlags] = useState<string[]>([])
  const [macros, setMacros] = useState<MacroValues>({})
  /** The rest of an edit is saved a moment later, or as the page goes, so the page stays once there was one. */
  const [edited, setEdited] = useState(false)
  useHeldPage(edited)

  const [savedFlash, setSavedFlash] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [addPageError, setAddPageError] = useState<string | null>(null)
  const [added, setAdded] = useState<{ index: number; name: string } | null>(null)
  /** The food added just now, whose recipe site may be offered. */
  const [addedFoodId, setAddedFoodId] = useState<string | null>(null)
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Stable ref to the latest save callback so the debounced flushers always
  // invoke the most recent closure rather than one captured at first render.
  const saveRef = useRef<(body: UpdateMealBody, page: PageVisit) => void>(() => {})
  const savesInFlightRef = useRef(new Set<Promise<boolean>>())
  const latestSaveRef = useRef(new Map<string, UpdateMealBody>())
  // The fields whose latest save failed.
  const unsavedRef = useRef<UpdateMealBody>({})
  const leftRef = useLeftRef()
  // Two flushers — food-items edits debounce 600 ms (mostly autocomplete +
  // qty/unit typing), meal_type custom edits debounce 600 ms too. Both
  // flush synchronously on unmount so navigating away mid-debounce doesn't
  // drop the user's last edit (the bug behind "Back doesn't show new item").
  // Each keeps the page of the edit: by the time the flushed save is sent, another one is open.
  const itemsFlusherRef = useRef(
    createDebouncedFlusher<{ body: UpdateMealBody; page: PageVisit }>(
      FOOD_ITEM_DEBOUNCE_MS,
      ({ body, page }) => saveRef.current(body, page),
    ),
  )
  // Serialized last-saved food_items body — used by commitItems to de-dupe
  // identical-payload schedules so on-load backfills don't trigger writes.
  const lastItemsBodyRef = useRef<string | null>(null)
  /** The rows as the server last answered them to this page, to tell a change made elsewhere. */
  const storedItemsRef = useRef<string | null>(null)
  /** The rows edited here, as sent, until the server has them. */
  const unsavedItemsRef = useRef<string | null>(null)
  /** Bumped when the rows are replaced, so each one starts over with its new food. */
  const [itemsVersion, setItemsVersion] = useState(0)
  const mealTypeFlusherRef = useRef(
    createDebouncedFlusher<{ meal_type: string; page: PageVisit }>(
      FOOD_ITEM_DEBOUNCE_MS,
      ({ meal_type, page }) => saveRef.current({ meal_type }, page),
    ),
  )

  // No unmount-time invalidate of ['meals']: every save mutation already
  // invalidates the list, and a manual invalidate racing a flushed save
  // caused a flicker.

  // Clear pending flash timer + flush both debouncers on unmount so any
  // mid-debounce edit is persisted before the route changes.
  useEffect(
    () => () => {
      if (flashTimer.current) clearTimeout(flashTimer.current)
      itemsFlusherRef.current.flush()
      mealTypeFlusherRef.current.flush()
    },
    [],
  )

  const takeStoredItems = (stored: MealWithEntries['food_items']): FoodItemEdit[] => {
    const rows = mealItemsToEdit(stored)
    setItems(rows)
    setItemsVersion((version) => version + 1)
    storedItemsRef.current = serializedItems(stored)
    unsavedItemsRef.current = null
    // Seeds the de-dupe ref so the first commitItems call (typically from
    // useAutoDefaultPortion's backfill) doesn't fire a no-op write.
    lastItemsBodyRef.current = JSON.stringify({ food_items: editItemsToBody(rows) })
    return rows
  }

  // Re-seed local fields only when navigating to a different meal — depending
  // on `[meal]` would re-run on every post-save refetch and clobber any
  // in-progress autocomplete draft (e.g. typing a new food item name when
  // a debounced save round-trips). Same fix as on FoodItemDetail.
  useEffect(() => {
    if (!meal) return
    setName(meal.name ?? '')
    setTimeStr(format(meal.time, "yyyy-MM-dd'T'HH:mm"))
    setNotes(meal.notes ?? '')
    // No meal_type means this was created via the ad-hoc flow — the user
    // explicitly opted out of a slot, so treat it as a custom "other" rather
    // than silently defaulting to lunch.
    setMealType(meal.meal_type ?? DEFAULT_CUSTOM_TYPE)
    unsavedRef.current = {}
    latestSaveRef.current = new Map()
    const initialItems = takeStoredItems(meal.food_items)
    const addedIndex = takeAdded(id)
    const addedItem = addedIndex === null ? undefined : initialItems[addedIndex]
    setAdded(addedIndex !== null && addedItem ? { index: addedIndex, name: addedItem.name } : null)
    setAddedFoodId(addedItem?.food_item_id ?? null)
    setFlags(meal.sensitivities ?? [])
    setMacros({
      calories: meal.calories,
      protein: meal.protein,
      carbs: meal.carbs,
      fat: meal.fat,
      fiber: meal.fiber,
    })
  }, [meal?.id])

  // Food added elsewhere, such as by the add page after it was left. Edits made here win.
  useEffect(() => {
    if (!meal || serializedItems(meal.food_items) === storedItemsRef.current) return
    const hasDraft = items.some((item) => lacksPortionCount(item) || (item._isNew && !item.food_item_id))
    if (hasDraft || unsavedItemsRef.current !== null) return
    takeStoredItems(meal.food_items)
    setAdded(null)
  }, [meal?.food_items, items])

  const updateMutation = useMutation({
    mutationFn: ({ body, page }: { body: UpdateMealBody; page: PageVisit }) =>
      updateMealApi(id, body, { from_page: () => page }),
    onError: (err: Error) => setSaveError(err.message ?? 'Save failed'),
    onSuccess: (saved, { body: { food_items } }) => {
      if (food_items) {
        storedItemsRef.current = serializedItems(saved.food_items)
        if (JSON.stringify({ food_items }) === unsavedItemsRef.current) unsavedItemsRef.current = null
      }
      queryClient.setQueryData<MealWithEntries>(
        ['meal', id],
        (known) => known && { ...saved, journal_entries: known.journal_entries },
      )
      setItems((rows) => withSavedMinimumFields(rows, saved.food_items))
      queryClient.invalidateQueries({ queryKey: ['meal', id] })
      queryClient.invalidateQueries({ queryKey: ['meals'] })
      setSaveError(null)
      setSavedFlash(true)
      if (flashTimer.current) clearTimeout(flashTimer.current)
      flashTimer.current = setTimeout(() => setSavedFlash(false), 1200)
    },
  })

  const deleteMutation = useMutation({
    mutationFn: () => deleteMealApi(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['meals'] })
      route('/meals')
    },
  })

  const save = (body: UpdateMealBody, page = pageRenewal.visit()) => {
    setSaveError(null)
    setAdded(null)
    setEdited(true)
    for (const field of Object.keys(body)) latestSaveRef.current.set(field, body)
    unsavedRef.current = fieldsOf(unsavedRef.current, (field) => !(field in body))
    const saving = updateMutation.mutateAsync({ body, page }).then(
      () => true,
      () => {
        const lost = fieldsOf(body, (field) => latestSaveRef.current.get(field) === body)
        unsavedRef.current = { ...unsavedRef.current, ...lost }
        return false
      },
    )
    savesInFlightRef.current.add(saving)
    void saving.then(() => savesInFlightRef.current.delete(saving))
  }
  saveRef.current = save

  /** Stores every edit made so far, one whose save failed included. False when that cannot be done. */
  const saveEverything = async (): Promise<boolean> => {
    // A field commits its text on blur, which a tap on a link does not cause everywhere.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    itemsFlusherRef.current.flush()
    mealTypeFlusherRef.current.flush()
    await Promise.all(savesInFlightRef.current)
    if (Object.keys(unsavedRef.current).length > 0) save(unsavedRef.current)
    return (await Promise.all(savesInFlightRef.current)).every(Boolean)
  }

  const addPageHref = `/meals/${id}/add`

  // The add page appends to the meal as stored, so what was edited here has to be stored first.
  const handleAddPage = async (e: MouseEvent) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    // The router listens on the window and ignores preventDefault.
    e.stopPropagation()
    const unfinished = items.find(lacksPortionCount)
    if (unfinished) {
      setAddPageError(`Fill in how much ${unfinished.name} first.`)
      return
    }
    setAddPageError(null)
    const stored = await saveEverything()
    if (leftRef.current) return
    if (stored) openAddPage(id, route)
    else setAddPageError('The last changes could not be saved. Try again.')
  }

  const label = mealLabelOf(name, mealType)
  usePageTitle(meal ? label : undefined)

  if (isLoading) {
    return (
      <div class="page page--full meal-detail-page">
        <p class="loading">Loading...</p>
      </div>
    )
  }
  if (!meal) {
    return (
      <div class="page page--full meal-detail-page">
        <p>Meal not found.</p>
      </div>
    )
  }

  const flagAreas: string[] = sensitivityFlags.map((f) => f.name)

  const commitItems = (next: FoodItemEdit[]) => {
    setItems(next)
    // Skip the entire save when any row is in a transient portion-editing
    // state (pinned to a portion but the count input is currently
    // empty/zero). Filtering the offending row out of the body would let
    // updateMealById's wholesale replace semantic silently delete the row
    // server-side until the count refills — and `flush()` on unmount would
    // commit the row-less body, losing the row entirely. Skipping the
    // schedule means other-row edits wait for the offending row to be
    // completed; preferable to silent server-side data loss.
    if (next.some(lacksPortionCount)) {
      setAdded(null)
      return
    }
    setAddPageError(null)
    const body = { food_items: editItemsToBody(next) }
    // De-dupe consecutive identical bodies — useAutoDefaultPortion's
    // backfill on load propagates through here with the same
    // food_item_portion_id + portion_count the server already has, and
    // there's no reason to round-trip a no-op write per detail-page open.
    const serialized = JSON.stringify(body)
    if (serialized === lastItemsBodyRef.current) return
    lastItemsBodyRef.current = serialized
    setEdited(true)
    unsavedItemsRef.current = serialized
    setAdded(null)
    itemsFlusherRef.current.schedule({ body, page: pageRenewal.visit() })
  }

  const undoAdded = () => {
    if (!added) return
    setAddedFoodId(null)
    commitItems(items.filter((_, i) => i !== added.index))
    itemsFlusherRef.current.flush()
  }

  const commitName = () => {
    if ((name || null) !== (meal.name ?? null)) save({ name: name || null })
  }
  const commitTime = () => {
    const d = new Date(timeStr)
    if (Number.isNaN(d.getTime())) return
    const iso = d.toISOString()
    if (iso !== meal.time.toISOString()) save({ time: iso })
  }
  const commitNotes = () => {
    if ((notes || null) !== (meal.notes ?? null)) save({ notes: notes || null })
  }
  const commitMacro = (field: MacroField, value: number | null) => {
    const current = meal[field] ?? null
    if (value !== current) save({ [field]: value } as UpdateMealBody)
  }

  return (
    <div class="page page--full meal-detail-page">
      <div class="detail-header">
        <a href={`/meals?date=${format(meal.time, 'yyyy-MM-dd')}`} class="back-link">
          &larr; Back
        </a>
        <div class="detail-actions">
          <SaveIndicator isPending={updateMutation.isPending} showSaved={savedFlash} error={saveError} />
          <ConfirmButton
            label="Delete"
            confirmMessage="Delete this meal?"
            onConfirm={() => deleteMutation.mutate()}
            isPending={deleteMutation.isPending}
          />
        </div>
      </div>

      {added && <AddedNotice name={added.name} meal={label} onUndo={undoAdded} />}
      {addedFoodId && <RecipeSiteOffer key={addedFoodId} foodItemId={addedFoodId} />}

      {meal.source && meal.source !== 'manual' && <p class="detail-source-caption">Source: {meal.source}</p>}

      <div class="detail-layout">
        <div class="detail-card">
          <div class="detail-row">
            <label>Type</label>
            <MealTypeEditor
              value={mealType}
              onChange={(v) => {
                setMealType(v)
                if (v === (meal.meal_type ?? '')) return
                if ((MEAL_TYPES as readonly string[]).includes(v)) {
                  // Dropdown selection — commit immediately, the debounce is
                  // only meaningful for free-text custom-type keystrokes.
                  mealTypeFlusherRef.current.cancel()
                  save({ meal_type: v })
                } else {
                  mealTypeFlusherRef.current.schedule({ meal_type: v, page: pageRenewal.visit() })
                }
              }}
              onCustomCommit={(v) => {
                // Blur of the custom input — flush any pending debounced save
                // so the final value is persisted without waiting out the
                // debounce window.
                if (v !== (meal.meal_type ?? '')) {
                  mealTypeFlusherRef.current.cancel()
                  save({ meal_type: v })
                }
              }}
            />
          </div>

          <div class="detail-row">
            <label>Time</label>
            <input
              type="datetime-local"
              value={timeStr}
              onInput={(e) => setTimeStr((e.target as HTMLInputElement).value)}
              onBlur={commitTime}
            />
          </div>

          <div class="detail-row">
            <label>Name</label>
            <input
              type="text"
              value={name}
              placeholder="Meal name"
              onInput={(e) => setName((e.target as HTMLInputElement).value)}
              onBlur={commitName}
            />
          </div>

          <div class="detail-row">
            <label>Flags</label>
            <MealFlagsEditor
              selected={flags}
              areas={flagAreas}
              onChange={(next) => {
                setFlags(next)
                save({ sensitivities: next })
              }}
            />
          </div>

          <LocationInfo start={meal.time} end={new Date(meal.time.getTime() + MEAL_LOCATION_WINDOW_MS)} />

          <div class="detail-row detail-row-block">
            <label>Food Items</label>
            <FoodItemsEditor
              key={itemsVersion}
              items={items}
              mealLabel={label}
              addPage={{ error: addPageError, href: addPageHref, onClick: (e) => void handleAddPage(e) }}
              onChange={commitItems}
              onRecipeAdded={setAddedFoodId}
            />
          </div>

          <div class="detail-row">
            <label>Macros</label>
            <MacrosEditor
              values={macros}
              onChange={(field, val) => setMacros((s) => ({ ...s, [field]: val }))}
              onCommit={commitMacro}
            />
          </div>

          <div class="detail-row">
            <label>Notes</label>
            <textarea
              value={notes}
              placeholder="Notes..."
              rows={3}
              onInput={(e) => setNotes((e.target as HTMLTextAreaElement).value)}
              onBlur={commitNotes}
            />
          </div>
        </div>

        {meal.nutrients && Object.keys(meal.nutrients).length > 0 ? (
          <div>
            <NutrientBreakdown nutrients={meal.nutrients} minimumFields={meal.minimum_fields} />
            {meal.nutrient_data_incomplete && (
              <p class="incomplete-notice">Some food items lack nutrient data — totals may be understated.</p>
            )}
          </div>
        ) : (
          <div class="nutrient-breakdown nutrient-placeholder" />
        )}
      </div>

      <NotesSection entityType="meal" entityId={id} />
      {(meal.journal_entries ?? []).length > 0 && (
        <JournalEntryRefs
          title="Mentioned in the journal"
          entries={meal.journal_entries ?? []}
          filter={{ id, type: 'meal' }}
        />
      )}
    </div>
  )
}
