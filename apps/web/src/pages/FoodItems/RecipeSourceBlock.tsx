import type { RecipeSource } from '@aurboda/api-spec'

import { format } from 'date-fns'

import { RECIPE_NUTRITION_LABELS, RecipeCredit } from '../../components/RecipeCredit'

/** Where an imported recipe came from; nothing for any other food. */
export function RecipeSourceBlock({ source }: { source: RecipeSource | undefined }) {
  if (!source) return null
  return (
    <p class="fi-attribution">
      <RecipeCredit source={source} />. {RECIPE_NUTRITION_LABELS[source.nutrition_state]}, read{' '}
      {format(new Date(source.fetched_at), 'yyyy-MM-dd')}.
    </p>
  )
}
