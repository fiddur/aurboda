import type { ApiToken, CreateApiTokenBody, UpdateApiTokenBody } from '@aurboda/api-spec'

import { tokenScopeInfo } from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'preact/hooks'

import { apiErrorMessage } from '../state/api'
import {
  apiTokenErrorMessage,
  createApiToken,
  listApiTokens,
  revokeApiToken,
  updateApiToken,
} from '../state/api/apiTokens'
import {
  accessConfirmMessage,
  emptyTokenForm,
  expiryLabel,
  formatTokenDate,
  limitOffer,
  newTokenBody,
  revokeConfirmMessage,
  tokenAccessLabel,
  tokenAccessOf,
  type TokenForm,
  tokenFormOf,
  tokenPatch,
} from './api-tokens'
import { ApiTokenForm } from './ApiTokenForm'
import { NewApiToken } from './NewApiToken'
import { SettingsSection } from './SettingsSection'
import { API_TOKENS_KEY } from './useSourceToken'
import './ApiTokensSettings.css'

export function ApiTokensSettings() {
  const { data: tokens, error, isLoading } = useQuery({ queryFn: listApiTokens, queryKey: API_TOKENS_KEY })

  return (
    <SettingsSection
      id="api-tokens"
      title="API tokens"
      description="A token lets an app or script use your account without your password or passkey: as the password in OwnTracks, in a scrobbler app, or as a Bearer token for the API and MCP. Limit it to one data source when it is for one, so that is all it opens. No token can change how you sign in, export all your data at once or delete your account. Revoke one you no longer use. Tokens keep working after a password change or reset, until an expiry you give them."
    >
      <CreateApiToken />
      {isLoading && <p class="loading">Loading…</p>}
      {error && <p class="error">{apiErrorMessage(error, 'The API tokens could not be loaded')}</p>}
      {tokens?.length === 0 && <p class="no-data">No API tokens yet.</p>}
      {tokens && tokens.length > 0 && (
        <ul class="api-tokens-list">
          {tokens.map((token) => (
            <ApiTokenItem key={token.id} token={token} />
          ))}
        </ul>
      )}
    </SettingsSection>
  )
}

function CreateApiToken() {
  const queryClient = useQueryClient()
  const [form, setForm] = useState(emptyTokenForm)

  const createMut = useMutation({
    mutationFn: ({ body }: { body: CreateApiTokenBody; sent: TokenForm }) => createApiToken(body),
    onSettled: () => queryClient.invalidateQueries({ queryKey: API_TOKENS_KEY }),
    // Emptied only as it was sent: what was typed since is for the next token.
    onSuccess: (_created, { sent }) => setForm((current) => (current === sent ? emptyTokenForm : current)),
  })

  const now = new Date()

  const onCreate = (e: Event) => {
    e.preventDefault()
    const body = newTokenBody(form, new Date())
    if (body) createMut.mutate({ body, sent: form })
    // Its date has passed since the form was drawn. Drawn again, it says so.
    else setForm({ ...form })
  }

  return (
    <>
      <form class="api-tokens-create" onSubmit={onCreate}>
        <ApiTokenForm form={form} idPrefix="new-api-token" now={now} onChange={setForm} />
        <button type="submit" class="btn-primary" disabled={!newTokenBody(form, now) || createMut.isPending}>
          {createMut.isPending ? 'Creating…' : 'Create token'}
        </button>
      </form>
      {createMut.data && <NewApiToken token={createMut.data.token} />}
      {createMut.isError && (
        <p class="error">{apiTokenErrorMessage(createMut.error, 'The token could not be created')}</p>
      )}
    </>
  )
}

/** The token is as it was when the form opened: against a list read again since, an untouched field would look changed. */
interface TokenDraft {
  form: TokenForm
  token: ApiToken
}

const isInView = (element: Element): boolean => {
  const { bottom, top } = element.getBoundingClientRect()
  return bottom > 0 && top < window.innerHeight
}

function ApiTokenItem({ token }: { token: ApiToken }) {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<TokenDraft | null>(null)
  const item = useRef<HTMLLIElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const refresh = () => queryClient.invalidateQueries({ queryKey: API_TOKENS_KEY })
  /** Shows the change at once. Reading the list again takes a while, and may fail. */
  const changeList = (change: (tokens: ApiToken[]) => ApiToken[]) =>
    queryClient.setQueryData<ApiToken[]>(API_TOKENS_KEY, (tokens) => tokens && change(tokens))

  const updateMut = useMutation({
    mutationFn: ({ patch }: { patch: UpdateApiTokenBody; sent: TokenDraft | null }) =>
      updateApiToken(token.id, patch),
    onSettled: refresh,
    onSuccess: (changed, { sent }) => {
      changeList((tokens) => tokens.map((other) => (other.id === changed.id ? changed : other)))
      if (draft === sent) return showDraft(null)
      // Changed while it was saved: it stays open with what is not saved yet.
      updateMut.reset()
      setDraft(draft && { form: draft.form, token: changed })
    },
  })
  const revokeMut = useMutation({
    mutationFn: () => revokeApiToken(token.id),
    onSettled: refresh,
    onSuccess: () => changeList((tokens) => tokens.filter(({ id }) => id !== token.id)),
  })
  const isPending = updateMut.isPending || revokeMut.isPending

  // What had the focus goes with the form or the offer, and a keyboard user would start over from the top.
  // It stays where it is, and so does the page, once the user has gone on to something else during a save.
  const showDraft = (shown: TokenDraft | null) => {
    updateMut.reset()
    setDraft(shown)
    const focused = document.activeElement
    if (focused && focused !== document.body && !item.current?.contains(focused)) return
    editButton.current?.focus({ preventScroll: !item.current || !isInView(item.current) })
  }

  // Closed now, the form would look cancelled while the save goes through. Not `disabled`: it takes the focus after.
  const onEdit = () => {
    if (!updateMut.isPending) showDraft(draft ? null : { form: tokenFormOf(token), token })
  }

  const onUpdate = (patch: UpdateApiTokenBody) => {
    const access = patch.scopes === undefined ? null : tokenAccessOf(patch.scopes)
    const question = accessConfirmMessage(token.name, tokenAccessOf(token.scopes), access)
    if (question === null || window.confirm(question)) updateMut.mutate({ patch, sent: draft })
  }

  const onRevoke = () => {
    if (window.confirm(revokeConfirmMessage(token.name))) revokeMut.mutate()
  }

  return (
    <li ref={item} class="api-tokens-item">
      <div class="api-tokens-item-text">
        <span class="api-tokens-name">{token.name}</span>
        <span>{tokenAccessLabel(token.scopes)}</span>
        <span class="api-tokens-dates">
          Created {formatTokenDate(token.created_at)} · Last used {formatTokenDate(token.last_used_at)}
        </span>
        <span class="api-tokens-dates">{expiryLabel(token)}</span>
      </div>
      <div class="api-tokens-item-buttons">
        <button
          ref={editButton}
          type="button"
          class="btn-secondary"
          aria-disabled={updateMut.isPending}
          aria-expanded={draft !== null}
          aria-label={`Edit ${token.name}`}
          onClick={onEdit}
        >
          Edit
        </button>
        <button
          type="button"
          class="btn-secondary"
          aria-label={`Revoke ${token.name}`}
          disabled={isPending}
          onClick={onRevoke}
        >
          Revoke
        </button>
      </div>
      {draft ? (
        <EditApiToken
          draft={draft}
          saving={updateMut.isPending}
          onCancel={() => showDraft(null)}
          onChange={setDraft}
          onSave={onUpdate}
        />
      ) : (
        <LimitOffer token={token} disabled={isPending} onLimit={onUpdate} />
      )}
      {updateMut.isError && (
        <p class="error">{apiErrorMessage(updateMut.error, 'The token could not be changed')}</p>
      )}
      {revokeMut.isError && (
        <p class="error">{apiErrorMessage(revokeMut.error, 'The token could not be revoked')}</p>
      )}
    </li>
  )
}

function LimitOffer({
  disabled,
  onLimit,
  token,
}: {
  disabled: boolean
  onLimit: (patch: UpdateApiTokenBody) => void
  token: ApiToken
}) {
  const offer = limitOffer(token, new Date())
  if (!offer) return null
  return (
    <div class="api-tokens-offer">
      <span>{offer.text}</span>
      <button
        type="button"
        class="btn-secondary"
        disabled={disabled}
        onClick={() => onLimit({ scopes: [offer.scope] })}
      >
        Limit to {tokenScopeInfo[offer.scope].name}
      </button>
    </div>
  )
}

function EditApiToken({
  draft,
  onCancel,
  onChange,
  onSave,
  saving,
}: {
  draft: TokenDraft
  onCancel: () => void
  onChange: (draft: TokenDraft) => void
  onSave: (patch: UpdateApiTokenBody) => void
  saving: boolean
}) {
  const { form, token } = draft
  const now = new Date()

  const onSubmit = (e: Event) => {
    e.preventDefault()
    const patch = tokenPatch(token, form, new Date())
    if (patch) onSave(patch)
    // As in the form for a new token: its date has passed.
    else onChange({ ...draft })
  }

  return (
    <form class="api-tokens-edit" onSubmit={onSubmit}>
      <ApiTokenForm
        form={form}
        idPrefix={`api-token-${token.id}`}
        now={now}
        onChange={(changed) => onChange({ form: changed, token })}
        token={token}
      />
      <div class="api-tokens-item-buttons">
        <button type="submit" class="btn-primary" disabled={saving || !tokenPatch(token, form, now)}>
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button type="button" class="btn-secondary" disabled={saving} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}
