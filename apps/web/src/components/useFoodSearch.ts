import { useEffect, useRef, useState } from 'preact/hooks'

import { type FoodItemEntity, searchFoodItemsApi } from '../state/api'
import { barcodeFromText } from '../utils/barcode'
import { recipeAddressFromText } from '../utils/recipeAddress'
import { useSiteSearch } from './useSiteSearch'

const SEARCH_DELAY_MS = 300
const SEARCH_LIMIT = 8
const MIN_QUERY_LENGTH = 2
const HAS_SCHEME = /^https?:\/\//i

export interface FoodSearchOptions {
  text: string
  /** No search is run while false. */
  active: boolean
  /** Without it no create row is offered. Must be stable between renders, as must the next two. */
  onCreate?: (name: string) => Promise<FoodItemEntity>
  /** Rejects with a message ready to show. */
  onLookupBarcode?: (barcode: string) => Promise<FoodItemEntity>
  /** Called when a search has answered. */
  onResults?: (results: FoodItemEntity[]) => void
  /** Whether a web address is offered as a recipe, and the person's recipe sites are searched. */
  takesRecipes: boolean
  /** False while the text was filled in rather than typed: then the sites are not searched by themselves. */
  typed?: boolean
}

const useBarcodeLookup = (
  trimmed: string,
  onLookupBarcode: ((barcode: string) => Promise<FoodItemEntity>) | undefined,
) => {
  const [lookingUp, setLookingUp] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const barcode = onLookupBarcode ? barcodeFromText(trimmed) : null

  useEffect(() => {
    setError(null)
  }, [trimmed])

  const lookup = async (code: string | null = barcode): Promise<FoodItemEntity | null> => {
    if (!onLookupBarcode || !code || lookingUp) return null
    setLookingUp(true)
    setError(null)
    try {
      return await onLookupBarcode(code)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The barcode lookup failed.')
      return null
    } finally {
      setLookingUp(false)
    }
  }

  return { barcode, error, lookingUp, lookup }
}

/** What a typed text offers: the foods that match, a barcode lookup, a recipe's address, a new food. */
export const useFoodSearch = ({
  text,
  active,
  onCreate,
  onLookupBarcode,
  onResults,
  takesRecipes,
  typed = true,
}: FoodSearchOptions) => {
  const [suggestions, setSuggestions] = useState<FoodItemEntity[]>([])
  const [searchedText, setSearchedText] = useState('')
  const [creating, setCreating] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout>>()
  const addressOnlyRef = useRef(false)
  const startedRef = useRef(0)
  const answeredRef = useRef(0)

  const trimmed = text.trim()
  const barcodeLookup = useBarcodeLookup(trimmed, onLookupBarcode)
  const { barcode } = barcodeLookup
  const recipe = takesRecipes ? recipeAddressFromText(trimmed) : null
  const isAddress = recipe !== null
  // Text without a scheme may be a food's name ("Dr.Oetker/pizza"), so it is still searched and can be created.
  const addressOnly = isAddress && HAS_SCHEME.test(trimmed)
  const canCreate = !!onCreate && trimmed.length >= MIN_QUERY_LENGTH && !barcode && !addressOnly
  const exactMatch = suggestions.some((s) => s.name.toLowerCase() === trimmed.toLowerCase())

  const siteSearch = useSiteSearch({
    active,
    enabled: takesRecipes && !isAddress && !barcode,
    text: trimmed,
    typed,
  })

  addressOnlyRef.current = addressOnly

  useEffect(() => {
    if (addressOnly) setSuggestions([])
  }, [addressOnly, trimmed])

  useEffect(() => {
    if (addressOnly) return
    if (trimmed.length < MIN_QUERY_LENGTH) {
      // Drops the answer of a search still on its way.
      answeredRef.current = ++startedRef.current
      setSuggestions([])
      return
    }
    if (!active) return

    clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(async () => {
      const search = ++startedRef.current
      try {
        const results = await searchFoodItemsApi(trimmed, SEARCH_LIMIT)
        // An address was pasted while this search was on its way, or a later search answered before it.
        if (addressOnlyRef.current || search < answeredRef.current) return
        answeredRef.current = search
        setSuggestions(results)
        onResults?.(results)
      } finally {
        if (search >= answeredRef.current) setSearchedText(trimmed)
      }
    }, SEARCH_DELAY_MS)

    return () => clearTimeout(debounceRef.current)
  }, [text, active, addressOnly, isAddress, onCreate, onLookupBarcode])

  const create = async (): Promise<FoodItemEntity | null> => {
    if (!onCreate || creating) return null
    setCreating(true)
    try {
      return await onCreate(trimmed)
    } finally {
      setCreating(false)
    }
  }

  return {
    addressOnly,
    barcodeLookup,
    create,
    creating,
    recipe,
    /** Whether the foods shown are the answer for the text as it is now. */
    searched: searchedText === trimmed,
    searchSitesNow: siteSearch.searchNow,
    showCreate: canCreate && !exactMatch,
    siteGroups: siteSearch.groups,
    suggestions,
    trimmed,
  }
}
