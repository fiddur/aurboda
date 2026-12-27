import type { FoodItemDetail, RecipePreview, RecipeSource } from '@aurboda/api-spec'

import { useMutation } from '@tanstack/react-query'
import { format } from 'date-fns'
import { useState } from 'preact/hooks'

import { RecipeChange } from '../../components/RecipeChange'
import { RECIPE_NUTRITION_LABELS, RecipeCredit } from '../../components/RecipeCredit'
import { previewRecipeApi } from '../../state/api'
import { messageOf } from '../../utils/messageOf'
import './recipeSourceBlock.scss'

interface RecipeSourceBlockProps {
  source: RecipeSource | undefined
  foodItemId: string
  onRefreshed: (food: FoodItemDetail) => void
}

function CheckResult({
  answer,
  foodItemId,
  source: { host, nutrition_state, url },
  onKeep,
  onRefreshed,
}: {
  answer: RecipePreview
  foodItemId: string
  source: RecipeSource
  onKeep: () => void
  onRefreshed: (food: FoodItemDetail) => void
}) {
  const { saved } = answer
  if (saved?.food_item_id !== foodItemId) {
    return (
      <p class="recipe-source-result" role="status">
        {host} now has another recipe at that address.
      </p>
    )
  }
  if (saved.page_status === 'read' && !saved.changed) {
    return (
      <p class="recipe-source-result" role="status">
        {nutrition_state === 'matched'
          ? `The numbers come from the ingredients you matched, so changes to them at ${host} are not noticed.`
          : `No changes at ${host}.`}
      </p>
    )
  }
  return <RecipeChange preview={answer} url={url} onKeep={onKeep} onRefreshed={onRefreshed} />
}

function ImportedFrom({
  source,
  foodItemId,
  onRefreshed,
}: RecipeSourceBlockProps & { source: RecipeSource }) {
  const [refreshed, setRefreshed] = useState(false)
  const check = useMutation({ mutationFn: () => previewRecipeApi(source.url) })

  return (
    <div class="recipe-source">
      <div class="recipe-source-line">
        <p class="fi-attribution">
          <RecipeCredit source={source} />. {RECIPE_NUTRITION_LABELS[source.nutrition_state]}, read{' '}
          {format(new Date(source.fetched_at), 'yyyy-MM-dd')}.
        </p>
        <button
          type="button"
          class="btn-secondary"
          disabled={check.isPending}
          onClick={() => {
            setRefreshed(false)
            check.mutate()
          }}
        >
          {check.isPending ? 'Checking…' : 'Check for changes'}
        </button>
      </div>
      {check.error && (
        <p class="recipe-source-error" role="alert">
          {messageOf(check.error)}
        </p>
      )}
      {check.data && (
        <CheckResult
          answer={check.data}
          foodItemId={foodItemId}
          source={source}
          onKeep={check.reset}
          onRefreshed={(food) => {
            onRefreshed(food)
            setRefreshed(true)
            check.reset()
          }}
        />
      )}
      {refreshed && (
        <p class="recipe-source-result" role="status">
          This food has the new numbers. Meals already logged keep theirs; "Re-snapshot meals" updates them.
        </p>
      )}
    </div>
  )
}

/** Where an imported recipe came from, and whether it has changed there; nothing for any other food. */
export function RecipeSourceBlock({ source, ...rest }: RecipeSourceBlockProps) {
  return source ? <ImportedFrom source={source} {...rest} /> : null
}
