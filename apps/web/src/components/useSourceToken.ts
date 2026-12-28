import type { SourceTokenScope } from '@aurboda/api-spec'

import { useMutation, useQueryClient } from '@tanstack/react-query'

import { createApiToken } from '../state/api'

export const API_TOKENS_KEY = ['apiTokens']

/** Creates a token that only sends the data of one source, for the page that sets the source up. */
export const useSourceToken = (name: string, scope: SourceTokenScope) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => createApiToken({ name, scopes: [scope] }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: API_TOKENS_KEY }),
  })
}
