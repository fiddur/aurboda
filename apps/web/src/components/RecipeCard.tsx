import type {
  FoodItemDetail,
  ImportRecipeIngredient,
  ImportRecipeInput,
  NutrientFields,
  RecipeNumbers,
  RecipePreview,
} from '@aurboda/api-spec'

import { NUTRIENT_FIELDS } from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createPortal } from 'preact/compat'
import { useEffect, useRef, useState } from 'preact/hooks'

import { fetchFoodItemDetailApi, importRecipeApi, previewRecipeApi } from '../state/api'
import { useHeldPage } from '../state/page-hold'
import { messageOf } from '../utils/messageOf'
import { AtLeast } from './AtLeast'
import {
  mealRowForAmount,
  type RecipeAmountMode,
  recipeAmountModes,
  recipeAmountValues,
  type RecipeMealRow,
} from './recipeAmount'
import { RecipeChange } from './RecipeChange'
import { RECIPE_NUTRITION_LABELS, RecipeCredit } from './RecipeCredit'
import { RecipeIngredients } from './RecipeIngredients'
import { RECIPE_SEARCH_KEY } from './recipeSites'
import './ShareActivityDialog.css'
import './recipeCard.scss'

const MACROS = NUTRIENT_FIELDS.filter((f) => f.category === 'macro')
const TYPED_FIELDS = [
  'calories',
  'protein',
  'carbs',
  'fat',
] as const satisfies readonly (keyof NutrientFields)[]
const STEPS = { grams: 10, unit: 1 } as const
const SHARES = [
  { label: '¼', share: 1 / 4 },
  { label: '⅓', share: 1 / 3 },
  { label: '½', share: 1 / 2 },
  { label: 'All', share: 1 },
]

type TypedNumbers = Partial<Record<(typeof TYPED_FIELDS)[number], string>>

interface AddRequest {
  /** For a recipe that is not in the foods yet. */
  body: ImportRecipeInput
  rowFor: (detail: FoodItemDetail) => RecipeMealRow | undefined
}

interface RecipeCardProps {
  url: string
  mealLabel: string
  /** Shown in the page instead of as a dialog over it. */
  inline?: boolean
  /** There is no meal to add to for now. */
  addDisabled?: boolean
  onAdd: (detail: FoodItemDetail, row: RecipeMealRow) => void
  /** `unread` when the address gave no recipe, so the caller can leave the text there to be corrected. */
  onClose: (reason: 'closed' | 'unread') => void
}

const stateLabel = ({ nutrition_state, per_100_g, per_portion }: RecipeNumbers): string => {
  const label = RECIPE_NUTRITION_LABELS[nutrition_state]
  if (nutrition_state !== 'full') return label
  const count = Object.values(per_portion ?? per_100_g ?? {}).filter((v) => typeof v === 'number').length
  return `${label}, ${count} values`
}

const modeLabel = (mode: RecipeAmountMode, numbers: RecipeNumbers): string => {
  if (mode === 'grams') return 'Grams'
  if (mode === 'share') return 'Share'
  return numbers.servings_text ?? 'Portions'
}

const shown = (value: number, unit: string): string => (unit === 'kcal' ? value.toFixed(0) : value.toFixed(1))

const percentText = (share: number): string => String(Math.round(share * 1000) / 10)

const defaultRow = (detail: FoodItemDetail): RecipeMealRow => ({
  quantity: detail.default_quantity ?? 1,
  unit: detail.default_unit,
})

const typedNutrients = (typed: TypedNumbers): NutrientFields =>
  Object.fromEntries(
    TYPED_FIELDS.flatMap((field) => {
      const value = parseFloat(typed[field] ?? '')
      return value >= 0 ? [[field, value]] : []
    }),
  )

function AmountValues({ numbers, values }: { numbers: RecipeNumbers; values: NutrientFields }) {
  return (
    <dl class="recipe-card-values">
      {MACROS.map(({ label, name, unit }) => {
        const value = values[name]
        if (value === undefined) return null
        return (
          <div key={name}>
            <dt>{label}</dt>
            <dd>
              <AtLeast field={name} minimumFields={numbers.minimum_fields} />
              {shown(value, unit)} {unit}
            </dd>
          </div>
        )
      })}
    </dl>
  )
}

function StepAmount({
  label,
  step,
  text,
  onChange,
}: {
  label: string
  step: number
  text: string
  onChange: (text: string) => void
}) {
  const amount = parseFloat(text) || 0
  const stepped = (by: number) => onChange(String(Math.round((amount + by) * 100) / 100))
  return (
    <div class="recipe-card-amount">
      <button
        type="button"
        class="btn-secondary"
        aria-label="Less"
        disabled={amount <= step}
        onClick={() => stepped(-step)}
      >
        −
      </button>
      <input
        type="number"
        min="0"
        step="any"
        aria-label={label}
        value={text}
        onInput={(e) => onChange((e.target as HTMLInputElement).value)}
      />
      <button type="button" class="btn-secondary" aria-label="More" onClick={() => stepped(step)}>
        +
      </button>
      <span>{label}</span>
    </div>
  )
}

function ShareAmount({ text, onChange }: { text: string; onChange: (text: string) => void }) {
  return (
    <div class="recipe-card-amount">
      {SHARES.map(({ label, share }) => (
        <button
          key={label}
          type="button"
          class="btn-secondary recipe-card-share"
          aria-pressed={text === percentText(share)}
          onClick={() => onChange(percentText(share))}
        >
          {label}
        </button>
      ))}
      <input
        type="number"
        min="0"
        max="100"
        step="any"
        aria-label="Percent of the whole recipe"
        value={text}
        onInput={(e) => onChange((e.target as HTMLInputElement).value)}
      />
      <span>%</span>
    </div>
  )
}

/** A typed percent as a share. ⅓ is shown as 33.3 and counted as a third. */
const shareFromText = (text: string): number =>
  SHARES.find(({ share }) => percentText(share) === text)?.share ?? parseFloat(text) / 100

const amountFromText = (mode: RecipeAmountMode, text: string): number | undefined => {
  const amount = mode === 'share' ? shareFromText(text) : parseFloat(text)
  return amount > 0 && (mode !== 'share' || amount <= 1) ? amount : undefined
}

interface ChoiceProps {
  preview: RecipePreview
  /** Those a meal gets: the stored ones of a saved recipe, else the page's. */
  numbers: RecipeNumbers
  mealLabel: string
  pending: boolean
  addDisabled: boolean
  onClose: () => void
  onAdd: (request: AddRequest) => void
}

function CardActions({
  mealLabel,
  pending,
  disabled,
  onClose,
  onAdd,
}: {
  mealLabel: string
  pending: boolean
  disabled: boolean
  onClose: () => void
  onAdd: () => void
}) {
  return (
    <div class="share-dialog-actions">
      <button type="button" class="btn-secondary" onClick={onClose}>
        Cancel
      </button>
      <button type="button" class="btn-primary" disabled={disabled || pending} onClick={onAdd}>
        {pending ? 'Adding…' : `Add to ${mealLabel}`}
      </button>
    </div>
  )
}

function AmountChoice({
  preview,
  numbers,
  modes,
  ingredients,
  mealLabel,
  pending,
  addDisabled,
  onClose,
  onAdd,
}: ChoiceProps & {
  modes: RecipeAmountMode[]
  /** What the numbers are worked out from, when they are not the page's. */
  ingredients?: ImportRecipeIngredient[]
}) {
  const [mode, setMode] = useState(modes[0])
  const [texts, setTexts] = useState<Record<RecipeAmountMode, string>>({
    grams: String(Math.round(numbers.portion_weight_g ?? 100) || 1),
    share: percentText(1 / 4),
    unit: '1',
  })
  const text = texts[mode]
  const setText = (next: string) => setTexts({ ...texts, [mode]: next })
  const amount = amountFromText(mode, text)

  return (
    <>
      <div class="tabs" role="tablist" aria-label="Count in">
        {modes.map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={m === mode}
            class={`tab ${m === mode ? 'tab--active' : ''}`}
            onClick={() => setMode(m)}
          >
            {modeLabel(m, numbers)}
          </button>
        ))}
      </div>
      {mode === 'share' ? (
        <ShareAmount text={text} onChange={setText} />
      ) : (
        <StepAmount
          key={mode}
          label={mode === 'grams' ? 'g' : modeLabel(mode, numbers)}
          step={STEPS[mode]}
          text={text}
          onChange={setText}
        />
      )}
      <AmountValues numbers={numbers} values={recipeAmountValues(numbers, mode, amount ?? 0)} />
      {mode === 'grams' && preview.weight_basis === 'ingredients' && (
        <p class="recipe-card-note">
          Weighed as ingredients. The finished food holds more per 100 g than this, so portions are more
          exact.
        </p>
      )}
      <CardActions
        mealLabel={mealLabel}
        pending={pending}
        disabled={addDisabled || amount === undefined}
        onClose={onClose}
        onAdd={() =>
          amount !== undefined &&
          onAdd({
            body: { url: preview.url, ...(ingredients && { ingredients }) },
            rowFor: (detail) => mealRowForAmount(detail, mode, amount),
          })
        }
      />
    </>
  )
}

type NoNumbersWay = 'match' | 'name' | 'type'

/** A recipe without numbers. Once it is in the foods they are typed there, not here. */
function NoNumbersChoice(props: ChoiceProps) {
  const { preview, mealLabel, pending, addDisabled, onClose, onAdd } = props
  const [way, setWay] = useState<NoNumbersWay>('name')
  const [hasMatched, setHasMatched] = useState(false)
  const [typed, setTyped] = useState<TypedNumbers>({})
  const typing = way === 'type'
  const nutrients = typedNutrients(typed)

  return (
    <>
      {!preview.saved && (
        <div class="recipe-card-choices">
          <label>
            <input
              type="radio"
              name="recipe-numbers"
              checked={way === 'name'}
              onChange={() => setWay('name')}
            />
            Log by name, without numbers
          </label>
          {preview.ingredients.length > 0 && (
            <label>
              <input
                type="radio"
                name="recipe-numbers"
                checked={way === 'match'}
                onChange={() => {
                  setWay('match')
                  setHasMatched(true)
                }}
              />
              Match the ingredients
            </label>
          )}
          <label>
            <input type="radio" name="recipe-numbers" checked={typing} onChange={() => setWay('type')} />
            Type the numbers
          </label>
        </div>
      )}
      {hasMatched && (
        // Hidden and not removed, so that trying another way keeps what was matched.
        <div hidden={way !== 'match'}>
          <RecipeIngredients url={preview.url}>
            {(matched) =>
              matched ? (
                <AmountChoice {...props} {...matched} modes={recipeAmountModes(matched.numbers)} />
              ) : (
                <div class="share-dialog-actions">
                  <button type="button" class="btn-secondary" onClick={onClose}>
                    Cancel
                  </button>
                </div>
              )
            }
          </RecipeIngredients>
        </div>
      )}
      {typing && (
        <fieldset class="recipe-card-typed">
          <legend>Per portion</legend>
          {MACROS.flatMap(({ label, name, unit }) => {
            const field = TYPED_FIELDS.find((f) => f === name)
            if (!field) return []
            return [
              <label key={field}>
                {label} ({unit})
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={typed[field] ?? ''}
                  onInput={(e) => setTyped({ ...typed, [field]: (e.target as HTMLInputElement).value })}
                />
              </label>,
            ]
          })}
        </fieldset>
      )}
      {way !== 'match' && (
        <CardActions
          mealLabel={mealLabel}
          pending={pending}
          disabled={addDisabled || (typing && Object.keys(nutrients).length === 0)}
          onClose={onClose}
          onAdd={() =>
            onAdd({ body: { url: preview.url, ...(typing && { nutrients }) }, rowFor: defaultRow })
          }
        />
      )}
    </>
  )
}

function RecipeHead({ preview, numbers }: Pick<ChoiceProps, 'numbers' | 'preview'>) {
  const [brokenPicture, setBrokenPicture] = useState(false)
  // Once the page has changed, what it leaves out is not what the stored numbers do.
  const missing = preview.saved?.changed ? [] : preview.missing_ingredients.map(({ name }) => name)
  return (
    <>
      {preview.image_url?.startsWith('https://') && !brokenPicture && (
        <img
          class="recipe-card-picture"
          src={preview.image_url}
          alt=""
          referrerpolicy="no-referrer"
          onError={() => setBrokenPicture(true)}
        />
      )}
      <p class="recipe-card-site">
        <a href={preview.url} target="_blank" rel="noopener noreferrer">
          {preview.host}
        </a>
        <span class={`recipe-card-state recipe-card-state--${numbers.nutrition_state}`}>
          {stateLabel(numbers)}
        </span>
      </p>
      {preview.saved && <p class="recipe-card-note">Already in your foods.</p>}
      {numbers.nutrition_state === 'at_least' && missing.length > 0 && (
        <p class="recipe-card-note">Not counted: {missing.join(', ')}</p>
      )}
    </>
  )
}

function useDialogFocus(active: boolean, onClose: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!active) return
    dialogRef.current?.focus()
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [active])

  return dialogRef
}

interface ReadRecipeProps extends Pick<ChoiceProps, 'addDisabled' | 'mealLabel' | 'onClose' | 'preview'> {
  url: string
  onAdd: RecipeCardProps['onAdd']
  /** Reads the page again, and rejects when that fails. */
  onReread: () => Promise<unknown>
  /** The button that closed the notice is gone, and the focus with it. */
  onNoticeClosed: () => void
}

function ReadRecipe({
  preview,
  url,
  mealLabel,
  addDisabled,
  onAdd,
  onClose,
  onReread,
  onNoticeClosed,
}: ReadRecipeProps) {
  const { saved } = preview
  const numbers: RecipeNumbers = saved ?? preview
  const modes = recipeAmountModes(numbers)
  const [keptNumbers, setKeptNumbers] = useState(false)

  const queryClient = useQueryClient()
  const importRecipe = async (body: ImportRecipeInput) => {
    const detail = await importRecipeApi(body)
    // What the recipe sites found says which recipes are in the foods.
    void queryClient.invalidateQueries({ queryKey: RECIPE_SEARCH_KEY })
    return detail
  }
  const addMutation = useMutation({
    mutationFn: async ({ body, rowFor }: AddRequest) => {
      const detail = saved ? await fetchFoodItemDetailApi(saved.food_item_id) : await importRecipe(body)
      const row = rowFor(detail)
      if (!row) {
        throw new Error('The food you already have has no unit for this amount. Choose another way to count.')
      }
      return { detail, row }
    },
  })
  const onAddRef = useRef(onAdd)
  onAddRef.current = onAdd
  const choice: ChoiceProps = {
    addDisabled,
    mealLabel,
    numbers,
    // A callback given to `mutate` is dropped when the card closes, so a cancelled import adds no row.
    onAdd: (request) =>
      addMutation.mutate(request, { onSuccess: ({ detail, row }) => onAddRef.current(detail, row) }),
    onClose,
    pending: addMutation.isPending,
    preview,
  }

  return (
    <>
      <RecipeHead preview={preview} numbers={numbers} />
      {!keptNumbers && (
        <RecipeChange
          preview={preview}
          url={url}
          onKeep={() => {
            setKeptNumbers(true)
            onNoticeClosed()
          }}
          onRefreshed={async () => {
            await onReread()
            onNoticeClosed()
          }}
        />
      )}
      {addMutation.error && (
        <p class="share-dialog-error" role="alert">
          {messageOf(addMutation.error)}
        </p>
      )}
      {modes.length > 0 ? (
        <AmountChoice key={modes.join()} {...choice} modes={modes} />
      ) : (
        <NoNumbersChoice {...choice} />
      )}
      <p class="recipe-card-credit">
        <RecipeCredit source={{ ...preview, nutrition_state: numbers.nutrition_state }} />
      </p>
    </>
  )
}

/** What a recipe's address gives, and how much of it goes on the meal. See docs/features/recipes.md. */
export function RecipeCard({
  url,
  mealLabel,
  inline = false,
  addDisabled = false,
  onAdd,
  onClose: onCloseWith,
}: RecipeCardProps) {
  useHeldPage()
  const {
    data: preview,
    error: previewError,
    refetch,
  } = useQuery({
    // A kept preview would miss that the recipe has since become a food item.
    gcTime: 0,
    queryFn: () => previewRecipeApi(url),
    queryKey: ['recipePreview', url],
    refetchOnWindowFocus: false,
    retry: false,
  })
  const onClose = () => onCloseWith(previewError && !preview ? 'unread' : 'closed')
  const dialogRef = useDialogFocus(!inline, onClose)

  const title = <h2 id="recipe-card-title">{preview?.title ?? 'Recipe'}</h2>
  const content = (
    <>
      {!preview && !previewError && <p role="status">Reading the recipe…</p>}

      {!preview && previewError && (
        <>
          <p class="share-dialog-error" role="alert">
            {messageOf(previewError)}
          </p>
          <div class="share-dialog-actions">
            <button type="button" class="btn-secondary" onClick={onClose}>
              Close
            </button>
          </div>
        </>
      )}

      {preview && (
        <ReadRecipe
          preview={preview}
          url={url}
          mealLabel={mealLabel}
          addDisabled={addDisabled}
          onAdd={onAdd}
          onClose={onClose}
          onReread={() => refetch({ throwOnError: true })}
          onNoticeClosed={() => dialogRef.current?.focus()}
        />
      )}
    </>
  )

  if (inline) {
    return (
      <section class="recipe-card recipe-card--inline" aria-labelledby="recipe-card-title">
        <div class="share-dialog-header">{title}</div>
        {content}
      </section>
    )
  }

  return createPortal(
    <div class="share-dialog-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        class="share-dialog recipe-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="recipe-card-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div class="share-dialog-header">
          {title}
          <button type="button" class="share-dialog-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        {content}
      </div>
    </div>,
    document.body,
  )
}
