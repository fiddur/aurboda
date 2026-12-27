import { useEffect, useRef, useState } from 'preact/hooks'

import type { FoodItemEntity } from '../state/api'

import { canScanBarcodes } from '../utils/barcodeReader'
import { ScanBarcodeButton } from './BarcodeScanner'
import { useFoodSearch } from './useFoodSearch'
import './FoodItemAutocomplete.css'

interface FoodItemAutocompleteProps {
  value: string
  onChange: (name: string) => void
  onSelect: (item: FoodItemEntity) => void
  /**
   * Optional explicit-create hook. When provided, a "+ Create '<value>'" row
   * is appended to the dropdown so the user can opt into creating a new
   * canonical food item from the typed name. Without this, the autocomplete
   * is search-only — preventing the backend's findOrCreate path from being
   * triggered implicitly by autosave keystrokes.
   */
  onCreate?: (name: string) => Promise<FoodItemEntity>
  /**
   * When provided and the typed text is a barcode (8 to 14 digits), a
   * "Look up barcode … at Open Food Facts" row is offered; the product it
   * resolves to is selected like a search result. Rejects with a message
   * ready to show.
   */
  onLookupBarcode?: (barcode: string) => Promise<FoodItemEntity>
  /**
   * When provided and the typed text is a web address, the dropdown offers a
   * "Get the recipe from …" row. With `https://` in front it is the only row and
   * no food search is run; without, the text may be a food's name and is searched too.
   */
  onPickRecipe?: (url: string) => void
  placeholder?: string
  class?: string
  autoFocus?: boolean
}

export function FoodItemAutocomplete({
  value,
  onChange,
  onSelect,
  onCreate,
  onLookupBarcode,
  onPickRecipe,
  placeholder,
  autoFocus,
  ...rest
}: FoodItemAutocompleteProps) {
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  // Whether the input is currently focused. Without this gate, every
  // FoodItemAutocomplete on a freshly-loaded meal would auto-fire a search
  // for its pre-filled value and pop its dropdown — N food items in a meal
  // = N dropdowns opening simultaneously on page load.
  const [hasFocus, setHasFocus] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const { addressOnly, barcodeLookup, create, creating, recipe, showCreate, suggestions, trimmed } =
    useFoodSearch({
      // Re-focusing a populated field also re-fetches.
      active: hasFocus,
      onCreate,
      onLookupBarcode,
      onResults: (results) => {
        // Open whenever there's a row to pick: with explicit-create enabled, zero
        // matches still means there's a "+ Create" row.
        setOpen(results.length > 0 || !!onCreate || recipe !== null || barcodeLookup.barcode !== null)
        setActiveIndex(-1)
      },
      takesRecipes: !!onPickRecipe,
      text: value,
    })
  const { barcode } = barcodeLookup
  const scannable = !!onLookupBarcode && canScanBarcodes()
  const { barcodeIndex, createIndex, optionCount, recipeIndex } = optionLayout(suggestions.length, {
    barcode: !!barcode,
    create: showCreate,
    recipe: recipe !== null,
  })

  useEffect(() => {
    if (!addressOnly) return
    setActiveIndex(-1)
    if (hasFocus) setOpen(true)
  }, [addressOnly, trimmed, hasFocus])

  useEffect(() => {
    if (!addressOnly && trimmed.length < 2) setOpen(false)
  }, [value, hasFocus, addressOnly])

  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('click', handler, true)
    return () => document.removeEventListener('click', handler, true)
  }, [open])

  const handleSelect = (item: FoodItemEntity) => {
    onChange(item.name)
    onSelect(item)
    setOpen(false)
  }

  const handleCreate = async () => {
    const created = await create()
    if (created) handleSelect(created)
  }

  const handleLookupBarcode = async () => {
    const item = await barcodeLookup.lookup()
    if (item) handleSelect(item)
  }

  const handlePickRecipe = () => {
    if (!recipe) return
    setOpen(false)
    onPickRecipe?.(recipe.url)
  }

  const handleScan = async (code: string) => {
    onChange(code)
    setOpen(true)
    const item = await barcodeLookup.lookup(code)
    if (item) handleSelect(item)
  }

  const handleKeyDown = (e: KeyboardEvent) => {
    if (!open || optionCount === 0) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIndex((i) => Math.min(i + 1, optionCount - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter' && activeIndex >= 0) {
      e.preventDefault()
      if (activeIndex === createIndex) {
        void handleCreate()
      } else if (activeIndex === barcodeIndex) {
        void handleLookupBarcode()
      } else if (activeIndex === recipeIndex) {
        handlePickRecipe()
      } else {
        handleSelect(suggestions[activeIndex])
      }
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div ref={ref} class={`food-autocomplete ${scannable ? 'has-scan' : ''} ${rest.class ?? ''}`}>
      <input
        ref={inputRef}
        type="text"
        value={value}
        placeholder={placeholder ?? 'Food name'}
        onInput={(e) => onChange((e.target as HTMLInputElement).value)}
        onKeyDown={handleKeyDown}
        onFocus={() => {
          setHasFocus(true)
          // Re-show pre-cached suggestions immediately. The effect will
          // re-fire to refresh them in the background.
          if (suggestions.length > 0 || showCreate || barcode) setOpen(true)
        }}
        onBlur={() => {
          // Don't close on blur — clicking a suggestion blurs the input
          // before its onClick fires, and the existing click-outside
          // handler already closes the dropdown when the user actually
          // clicks away. Just stop firing fresh searches.
          setHasFocus(false)
        }}
      />
      {scannable && (
        <ScanBarcodeButton variant="icon" class="ac-scan" onCode={(code) => void handleScan(code)} />
      )}
      {open && optionCount > 0 && (
        <ul class="autocomplete-dropdown">
          {suggestions.map((item, i) => (
            <li
              key={item.id}
              class={`autocomplete-option ${i === activeIndex ? 'active' : ''}`}
              onMouseEnter={() => setActiveIndex(i)}
              onClick={() => handleSelect(item)}
            >
              <span class="ac-name">{item.name}</span>
              <span class="ac-cal">
                {item.calories !== undefined ? `${item.calories} kcal` : '(no data)'}
              </span>
            </li>
          ))}
          {barcode && (
            <BarcodeOption
              barcode={barcode}
              active={barcodeIndex === activeIndex}
              lookingUp={barcodeLookup.lookingUp}
              error={barcodeLookup.error}
              onHover={() => setActiveIndex(barcodeIndex)}
              onPick={() => void handleLookupBarcode()}
            />
          )}
          <RecipeOption
            host={recipe?.host}
            active={recipeIndex === activeIndex}
            onHover={() => setActiveIndex(recipeIndex)}
            onPick={handlePickRecipe}
          />
          {showCreate && (
            <li
              key="__create"
              class={`autocomplete-option autocomplete-create ${createIndex === activeIndex ? 'active' : ''}`}
              onMouseEnter={() => setActiveIndex(createIndex)}
              onClick={() => void handleCreate()}
            >
              <span class="ac-name">{creating ? 'Creating…' : <>+ Create &ldquo;{trimmed}&rdquo;</>}</span>
            </li>
          )}
        </ul>
      )}
    </div>
  )
}

function BarcodeOption({
  barcode,
  active,
  lookingUp,
  error,
  onHover,
  onPick,
}: {
  barcode: string
  active: boolean
  lookingUp: boolean
  error: string | null
  onHover: () => void
  onPick: () => void
}) {
  return (
    <li
      class={`autocomplete-option autocomplete-barcode ${active ? 'active' : ''}`}
      onMouseEnter={onHover}
      onClick={onPick}
    >
      <span class="ac-name">
        {lookingUp
          ? `Looking up barcode ${barcode} at Open Food Facts…`
          : `Look up barcode ${barcode} at Open Food Facts`}
        {error && (
          <span class="ac-error" role="alert">
            {error}
          </span>
        )}
      </span>
    </li>
  )
}

function RecipeOption({
  host,
  active,
  onHover,
  onPick,
}: {
  host: string | undefined
  active: boolean
  onHover: () => void
  onPick: () => void
}) {
  if (host === undefined) return null
  return (
    <li
      class={`autocomplete-option autocomplete-recipe ${active ? 'active' : ''}`}
      onMouseEnter={onHover}
      onClick={onPick}
    >
      <span class="ac-name">Get the recipe from {host}</span>
    </li>
  )
}

/** Suggestions first, then the barcode or recipe row, then the create row; -1 for a row that is not shown. */
const optionLayout = (
  suggestionCount: number,
  rows: { barcode: boolean; create: boolean; recipe: boolean },
) => {
  // A text is never both a barcode and an address.
  const afterLookup = suggestionCount + (rows.barcode || rows.recipe ? 1 : 0)
  return {
    barcodeIndex: rows.barcode ? suggestionCount : -1,
    createIndex: rows.create ? afterLookup : -1,
    optionCount: afterLookup + (rows.create ? 1 : 0),
    recipeIndex: rows.recipe ? suggestionCount : -1,
  }
}
