import { useQueryClient } from '@tanstack/react-query'

import { useOnRecategorized } from './recategorization'

export function RecategorizingNotice() {
  const queryClient = useQueryClient()
  const running = useOnRecategorized(() => {
    for (const queryKey of [
      ['uncategorized-apps'],
      ['productivity-apps'],
      ['category-recent-entries'],
      ['trend'],
    ]) {
      void queryClient.invalidateQueries({ queryKey })
    }
  })

  if (!running) return null
  return (
    <div class="recategorizing-notice" role="status">
      Recategorizing screen time in the background…
    </div>
  )
}
