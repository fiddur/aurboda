import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { describe, expect, test, vi } from 'vitest'

import { afterRefetch } from './refetch'

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('afterRefetch', () => {
  test('waits for fresh rows, also when the key is invalidated again in the same tick', async () => {
    const queryClient = new QueryClient()
    const replies: Array<(rows: string) => void> = []
    const observer = new QueryObserver(queryClient, {
      queryFn: () => new Promise<string>((resolve) => replies.push(resolve)),
      queryKey: ['uncategorized-apps', 30],
    })
    const unsubscribe = observer.subscribe(() => {})
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    replies[0]('before')
    await vi.waitFor(() => expect(queryClient.getQueryData(['uncategorized-apps', 30])).toBe('before'))

    let refetched = false
    const done = afterRefetch(queryClient, ['uncategorized-apps']).then(() => {
      refetched = true
    })
    void queryClient.invalidateQueries({ queryKey: ['uncategorized-apps'] })
    await tick()
    expect(replies).toHaveLength(3)

    replies[1]('cancelled')
    await tick()
    expect(refetched).toBe(false)

    replies[2]('after')
    await done
    expect(queryClient.getQueryData(['uncategorized-apps', 30])).toBe('after')
    unsubscribe()
  })
})
