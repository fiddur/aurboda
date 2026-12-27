import type { FoodItemDetail, ImportRecipeBody, NutrientFields, RecipePreview } from '@aurboda/api-spec'

import { NUTRIENT_FIELDS } from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createPortal } from 'preact/compat'
import { useEffect, useRef, useState } from 'preact/hooks'

import { importRecipeApi, previewRecipeApi } from '../state/api'
import { AtLeast } from './AtLeast'
import {
  mealRowForAmount,
  type RecipeAmountMode,
  recipeAmountModes,
  recipeAmountValues,
  type RecipeMealRow,
} from './recipeAmount'
import { RECIPE_NUTRITION_LABELS, RecipeCredit } from './RecipeCredit'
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

interface ImportRequest {
  body: ImportRecipeBody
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

const messageOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : 'Something went wrong. Try again in a moment.'

const stateLabel = ({ nutrition_state, per_100_g, per_portion }: RecipePreview): string => {
  const label = RECIPE_NUTRITION_LABELS[nutrition_state]
  if (nutrition_state !== 'full') return label
  const count = Object.values(per_portion ?? per_100_g ?? {}).filter((v) => typeof v === 'number').length
  return `${label}, ${count} values`
}

const modeLabel = (mode: RecipeAmountMode, preview: RecipePreview): string => {
  if (mode === 'grams') return 'Grams'
  if (mode === 'share') return 'Share'
  return preview.servings_text ?? 'Portions'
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

function AmountValues({ preview, values }: { preview: RecipePreview; values: NutrientFields }) {
  return (
    <dl class="recipe-card-values">
      {MACROS.map(({ label, name, unit }) => {
        const value = values[name]
        if (value === undefined) return null
        return (
          <div key={name}>
            <dt>{label}</dt>
            <dd>
              <AtLeast field={name} minimumFields={preview.minimum_fields} />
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
  mealLabel: string
  pending: boolean
  addDisabled: boolean
  onClose: () => void
  onImport: (request: ImportRequest) => void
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
  modes,
  mealLabel,
  pending,
  addDisabled,
  onClose,
  onImport,
}: ChoiceProps & { modes: RecipeAmountMode[] }) {
  const [mode, setMode] = useState(modes[0])
  const [texts, setTexts] = useState<Record<RecipeAmountMode, string>>({
    grams: String(Math.round(preview.portion_weight_g ?? 100) || 1),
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
            {modeLabel(m, preview)}
          </button>
        ))}
      </div>
      {mode === 'share' ? (
        <ShareAmount text={text} onChange={setText} />
      ) : (
        <StepAmount
          key={mode}
          label={mode === 'grams' ? 'g' : modeLabel(mode, preview)}
          step={STEPS[mode]}
          text={text}
          onChange={setText}
        />
      )}
      <AmountValues preview={preview} values={recipeAmountValues(preview, mode, amount ?? 0)} />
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
          onImport({ body: { url: preview.url }, rowFor: (detail) => mealRowForAmount(detail, mode, amount) })
        }
      />
    </>
  )
}

/** A recipe without numbers. Once it is in the foods, an import returns it as it is and ignores typed numbers. */
function NoNumbersChoice({ preview, mealLabel, pending, addDisabled, onClose, onImport }: ChoiceProps) {
  const [typing, setTyping] = useState(false)
  const [typed, setTyped] = useState<TypedNumbers>({})
  const nutrients = typedNutrients(typed)

  return (
    <>
      {preview.food_item_id === undefined && (
        <div class="recipe-card-choices">
          <label>
            <input type="radio" name="recipe-numbers" checked={!typing} onChange={() => setTyping(false)} />
            Log by name, without numbers
          </label>
          <label>
            <input type="radio" name="recipe-numbers" checked={typing} onChange={() => setTyping(true)} />
            Type the numbers
          </label>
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
      <CardActions
        mealLabel={mealLabel}
        pending={pending}
        disabled={addDisabled || (typing && Object.keys(nutrients).length === 0)}
        onClose={onClose}
        onAdd={() =>
          onImport({ body: { url: preview.url, ...(typing && { nutrients }) }, rowFor: defaultRow })
        }
      />
    </>
  )
}

function RecipeHead({ preview }: { preview: RecipePreview }) {
  const [brokenPicture, setBrokenPicture] = useState(false)
  const missing = preview.missing_ingredients.map(({ name }) => name)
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
        <span class={`recipe-card-state recipe-card-state--${preview.nutrition_state}`}>
          {stateLabel(preview)}
        </span>
      </p>
      {preview.food_item_id !== undefined && (
        <p class="recipe-card-note">Already in your foods. The meal gets the values stored there.</p>
      )}
      {preview.nutrition_state === 'at_least' && missing.length > 0 && (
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

/** What a recipe's address gives, and how much of it goes on the meal. See docs/features/recipes.md. */
export function RecipeCard({
  url,
  mealLabel,
  inline = false,
  addDisabled = false,
  onAdd,
  onClose: onCloseWith,
}: RecipeCardProps) {
  const { data: preview, error: previewError } = useQuery({
    // A kept preview would miss that the recipe has since become a food item.
    gcTime: 0,
    queryFn: () => previewRecipeApi(url),
    queryKey: ['recipePreview', url],
    refetchOnWindowFocus: false,
    retry: false,
  })
  const onClose = () => onCloseWith(previewError && !preview ? 'unread' : 'closed')
  const dialogRef = useDialogFocus(!inline, onClose)

  const queryClient = useQueryClient()
  const importMutation = useMutation({
    mutationFn: async ({ body, rowFor }: ImportRequest) => {
      const detail = await importRecipeApi(body)
      // What the recipe sites found says which recipes are in the foods.
      void queryClient.invalidateQueries({ queryKey: RECIPE_SEARCH_KEY })
      const row = rowFor(detail)
      if (!row) {
        throw new Error('The food you already have has no unit for this amount. Choose another way to count.')
      }
      return { detail, row }
    },
  })
  const onAddRef = useRef(onAdd)
  onAddRef.current = onAdd
  // A callback given to `mutate` is dropped when the card closes, so a cancelled import adds no row.
  const importRecipe = (request: ImportRequest) =>
    importMutation.mutate(request, { onSuccess: ({ detail, row }) => onAddRef.current(detail, row) })

  const modes = preview ? recipeAmountModes(preview) : []
  const choice = preview && {
    addDisabled,
    mealLabel,
    onClose,
    onImport: importRecipe,
    pending: importMutation.isPending,
    preview,
  }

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

      {choice && (
        <>
          <RecipeHead preview={choice.preview} />
          {importMutation.error && (
            <p class="share-dialog-error" role="alert">
              {messageOf(importMutation.error)}
            </p>
          )}
          {modes.length > 0 ? <AmountChoice {...choice} modes={modes} /> : <NoNumbersChoice {...choice} />}
          <p class="recipe-card-credit">
            <RecipeCredit source={choice.preview} />
          </p>
        </>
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
