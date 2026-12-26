import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { apiErrorMessage } from '../state/api'
import { createApiToken, listApiTokens, revokeApiToken } from '../state/api/apiTokens'
import { apiTokenName, formatTokenDate, revokeConfirmMessage } from './api-tokens'
import { NewApiToken } from './NewApiToken'
import { SettingsSection } from './SettingsSection'
import './ApiTokensSettings.css'

export function ApiTokensSettings() {
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [secret, setSecret] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const { data: tokens, isLoading } = useQuery({ queryFn: listApiTokens, queryKey: ['apiTokens'] })

  const createMut = useMutation({
    mutationFn: createApiToken,
    onError: (err) => setError(apiErrorMessage(err, 'The token could not be created')),
    onSuccess: (created) => {
      setSecret(created.token)
      setName('')
      void queryClient.invalidateQueries({ queryKey: ['apiTokens'] })
    },
  })

  const revokeMut = useMutation({
    mutationFn: revokeApiToken,
    onError: (err) => setError(apiErrorMessage(err, 'The token could not be revoked')),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['apiTokens'] }),
  })

  const validName = apiTokenName(name)

  const onCreate = (e: Event) => {
    e.preventDefault()
    if (!validName) return
    setError(null)
    setSecret(null)
    createMut.mutate(validName)
  }

  const onRevoke = (id: string, tokenName: string) => {
    if (window.confirm(revokeConfirmMessage(tokenName))) {
      setError(null)
      revokeMut.mutate(id)
    }
  }

  return (
    <SettingsSection
      id="api-tokens"
      title="API tokens"
      description="A token lets an app or script use your account without your password or passkey: as the password in OwnTracks, or as a Bearer token for the API and MCP. Each token can read and change your data, but cannot change how you sign in (no new tokens, passkeys or sign-in providers), export all your data at once or delete your account. Revoke one you no longer use. Tokens keep working after a password change or reset."
    >
      <form class="api-tokens-create" onSubmit={onCreate}>
        <div class="form-field">
          <label for="api-token-name">Name</label>
          <input
            id="api-token-name"
            type="text"
            maxLength={100}
            placeholder="For example: OwnTracks on my phone"
            value={name}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
          />
        </div>
        <button type="submit" class="primary" disabled={!validName || createMut.isPending}>
          {createMut.isPending ? 'Creating…' : 'Create token'}
        </button>
      </form>

      {secret && <NewApiToken token={secret} />}

      {error && <p class="error">{error}</p>}

      {isLoading ? (
        <p class="loading">Loading…</p>
      ) : tokens && tokens.length > 0 ? (
        <ul class="api-tokens-list">
          {tokens.map((token) => (
            <li key={token.id} class="api-tokens-item">
              <div class="api-tokens-item-text">
                <span class="api-tokens-name">{token.name}</span>
                <span class="api-tokens-dates">
                  Created {formatTokenDate(token.created_at)} · Last used{' '}
                  {formatTokenDate(token.last_used_at)}
                </span>
              </div>
              <button
                type="button"
                disabled={revokeMut.isPending}
                onClick={() => onRevoke(token.id, token.name)}
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p class="no-data">No API tokens yet.</p>
      )}
    </SettingsSection>
  )
}
