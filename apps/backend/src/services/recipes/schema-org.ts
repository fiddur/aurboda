import type { RecipeRead } from './types.ts'

import { parseIngredientLine } from './ingredient-rows.ts'
import { jsonLdBlocks } from './page.ts'
import { parseRecipeYield, schemaOrgNutrients } from './schema-org-values.ts'
import { httpsUrl, isoTime, isRecord, MAX_INGREDIENT, MAX_INGREDIENTS, MAX_TITLE, pageText } from './text.ts'

/** Deeper than any real page nests its `@graph`; the page chooses the depth, and the walk recurses. */
const MAX_DEPTH = 8

const isRecipe = (node: Record<string, unknown>): boolean =>
  [node['@type']]
    .flat()
    .some((type) => typeof type === 'string' && /^(?:https?:\/\/schema\.org\/|schema:)?Recipe$/.test(type))

const recipesIn = (node: unknown, depth = 0): Record<string, unknown>[] => {
  if (depth > MAX_DEPTH) return []
  if (Array.isArray(node)) return node.flatMap((item) => recipesIn(item, depth + 1))
  if (!isRecord(node)) return []
  return isRecipe(node) ? [node] : recipesIn(node['@graph'], depth + 1)
}

const imageUrl = (image: unknown, base: string): string | undefined => {
  for (const candidate of [image].flat()) {
    const url = httpsUrl(isRecord(candidate) ? (candidate.url ?? candidate.contentUrl) : candidate, base)
    if (url !== undefined) return url
  }
  return undefined
}

const ingredientLines = (ingredients: unknown): string[] =>
  [ingredients]
    .flat()
    .slice(0, MAX_INGREDIENTS)
    .map((line) => pageText(line, MAX_INGREDIENT))
    .filter((line) => line !== undefined)

/** The first schema.org `Recipe` with a name in the page's JSON-LD. */
export const parseSchemaOrgRecipe = (html: string, url: string): RecipeRead | null => {
  for (const node of recipesIn(jsonLdBlocks(html))) {
    const title = pageText(node.name, MAX_TITLE)
    if (title === undefined) continue
    const nutrients = schemaOrgNutrients(node.nutrition)
    const ingredients = ingredientLines(node.recipeIngredient)
    const hasNutrition = Object.keys(nutrients).length > 0
    return {
      ...parseRecipeYield(node.recipeYield),
      format: 'schema_org',
      host: new URL(url).host,
      image_url: imageUrl(node.image, url),
      ingredient_rows: ingredients.map(parseIngredientLine),
      ingredients,
      minimum_fields: [],
      missing_ingredients: [],
      nutrition_state: hasNutrition ? 'main_only' : 'none',
      per_portion: hasNutrition ? nutrients : undefined,
      source_updated_at: isoTime(node.dateModified),
      title,
      url,
    }
  }
  return null
}
