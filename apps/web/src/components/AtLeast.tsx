/** "≥ " before the value of a nutrient that is a minimum; nothing for any other. */
export function AtLeast({ field, minimumFields }: { field: string; minimumFields: string[] | undefined }) {
  if (!minimumFields?.includes(field)) return null
  return (
    <>
      <span role="img" title="at least" aria-label="at least">
        ≥
      </span>{' '}
    </>
  )
}
