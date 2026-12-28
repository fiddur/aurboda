import type { SourceTokenScope } from '@aurboda/api-spec'

import { useMutation, useQueryClient } from '@tanstack/react-query'

import { createApiToken } from '../state/api'

export const API_TOKENS_KEY = ['apiTokens']

/** Reads the list of tokens again. Not awaited: what happened to a token is told without waiting for that. */
export const useRereadApiTokens = () => {
  const queryClient = useQueryClient()
  return () => void queryClient.invalidateQueries({ queryKey: API_TOKENS_KEY })
}

/** Creates a token that only sends the data of one source, for the page that sets the source up. */
export const useSourceToken = (name: string, scope: SourceTokenScope) =>
  useMutation({
    mutationFn: () => createApiToken({ name, scopes: [scope] }),
    onSettled: useRereadApiTokens(),
  })
