import type { RecipeSource } from '@aurboda/api-spec'

export const RECIPE_NUTRITION_LABELS: Readonly<Record<RecipeSource['nutrition_state'], string>> = {
  at_least: 'At least',
  full: 'Full nutrition',
  main_only: 'Main nutrients only',
  none: 'No nutrition on the page',
  typed: 'Typed numbers',
}

/** The recipe's site as a link and, where Byggvir's numbers are used, the source they come from. */
export function RecipeCredit({
  source,
}: {
  source: Pick<RecipeSource, 'format' | 'host' | 'nutrition_state' | 'url'>
}) {
  const usesByggvirNumbers =
    source.format === 'byggvir' && source.nutrition_state !== 'none' && source.nutrition_state !== 'typed'
  return (
    <>
      From{' '}
      <a href={source.url} target="_blank" rel="noopener noreferrer">
        {source.host}
      </a>
      {usesByggvirNumbers && '. Nutrition from Livsmedelsverket, CC BY 4.0'}
    </>
  )
}
