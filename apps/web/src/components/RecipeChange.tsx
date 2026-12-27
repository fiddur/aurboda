import type { FoodItemDetail, RecipePreview, RecipeSaved } from '@aurboda/api-spec'

import { useMutation, useQueryClient } from '@tanstack/react-query'

import { importRecipeApi } from '../state/api'
import { messageOf } from '../utils/messageOf'
import { changedNutrientsText, energyChangeText, sizeChangeText } from './recipeChangeText'
import './recipeChange.scss'

const WORKS_AS_BEFORE = 'Your saved food works as before.'

interface RecipeChangeProps {
  preview: RecipePreview
  /** What the preview was asked for with, which the recipe is known by when its page has moved. */
  url: string
  onKeep: () => void
  /** The food has the page's numbers now. A rejection is shown as a failure of the refresh. */
  onRefreshed: (food: FoodItemDetail) => Promise<void> | void
}

function UnreadPage({ host, status }: { host: string; status: RecipeSaved['page_status'] }) {
  return (
    <p class="recipe-change" role="status">
      {status === 'needs_sign_in' && (
        <>
          <a href="/recipe-sites">Sign in</a> to {host} again to check this recipe.
        </>
      )}
      {status === 'gone' && `This recipe is no longer at ${host}.`}
      {status === 'unreadable' && `${host} could not be read just now.`} {WORKS_AS_BEFORE}
    </p>
  )
}

function ChangedNumbers({
  preview,
  url,
  saved,
  onKeep,
  onRefreshed,
}: RecipeChangeProps & { saved: RecipeSaved }) {
  const queryClient = useQueryClient()
  const refresh = useMutation({
    mutationFn: async () => {
      const food = await importRecipeApi({ refresh: true, url })
      for (const queryKey of [['foodItem', food.id], ['foodItems'], ['recentRecipes']]) {
        void queryClient.invalidateQueries({ queryKey })
      }
      await onRefreshed(food)
    },
  })
  const wouldEmptyFood =
    preview.nutrition_state === 'none' && (saved.per_portion ?? saved.per_100_g) !== undefined

  const { changed_fields } = saved
  const changes = [
    changed_fields.includes('calories') && energyChangeText(saved, preview),
    changedNutrientsText(changed_fields),
    sizeChangeText(saved, preview, changed_fields),
  ]

  return (
    <div class="recipe-change">
      <div role="status">
        <p>This recipe has changed at {preview.host} since you saved it.</p>
        {wouldEmptyFood ? (
          <p>The page has no numbers any more.</p>
        ) : (
          changes.map((text) => text && <p key={text}>{text}</p>)
        )}
        {!wouldEmptyFood && saved.edited_by_hand && (
          <p>You have edited this food by hand. The new numbers replace your edits.</p>
        )}
      </div>
      {refresh.error && (
        <p class="recipe-change-error" role="alert">
          {messageOf(refresh.error)}
        </p>
      )}
      {!wouldEmptyFood && (
        <div class="recipe-change-actions">
          <button
            type="button"
            class="btn-secondary"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate()}
          >
            {refresh.isPending ? 'Getting the new numbers…' : 'Use the new numbers'}
          </button>
          <button type="button" class="btn-secondary" disabled={refresh.isPending} onClick={onKeep}>
            Keep mine
          </button>
        </div>
      )}
    </div>
  )
}

/** What a saved recipe's page says now, when that differs from what is stored or cannot be told. */
export function RecipeChange(props: RecipeChangeProps) {
  const { host, saved } = props.preview
  if (!saved) return null
  if (saved.page_status !== 'read') return <UnreadPage host={host} status={saved.page_status} />
  return saved.changed ? <ChangedNumbers {...props} saved={saved} /> : null
}
