import type { RecipeSite, RecipeSiteSuggestion } from '@aurboda/api-spec'

import { RECIPE_SITE_NAME_MAX } from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'preact/hooks'

import { RECIPE_SITE_SUGGESTIONS_KEY, refreshRecipeSites, useRecipeSites } from '../../components/recipeSites'
import { UndoBar } from '../../components/UndoBar'
import {
  addRecipeSiteApi,
  completeRecipeSiteSignInApi,
  connectRecipeSiteApi,
  disconnectRecipeSiteApi,
  fetchRecipeSiteSuggestionsApi,
  removeRecipeSiteApi,
  updateRecipeSiteApi,
} from '../../state/api'
import { auth } from '../../state/auth'
import { siteAddressFromText } from '../../utils/recipeAddress'
import { callbackErrorText, oauthReturn, useOAuthCompletion } from '../DataSources/oauthReturn'
import { LogInToFinishLink } from '../DataSources/shared'
import './recipeSites.scss'

function ErrorLine({ message }: { message: string | undefined }) {
  if (message === undefined) return null
  return (
    <p class="recipe-sites-error" role="alert">
      {message}
    </p>
  )
}

/** Reads the sites again after something on the page changed them. */
type OnChanged = () => Promise<void>

function RenameForm({
  site,
  onChanged,
  onClose,
}: {
  site: RecipeSite
  onChanged: OnChanged
  onClose: () => void
}) {
  const [name, setName] = useState(site.name)
  const rename = useMutation({
    mutationFn: async (next: string) => {
      await updateRecipeSiteApi(site.id, { name: next })
      await onChanged()
    },
    onSuccess: onClose,
  })

  return (
    <form
      class="recipe-sites-form"
      onSubmit={(e) => {
        e.preventDefault()
        rename.mutate(name.trim())
      }}
    >
      <input
        type="text"
        aria-label={`Name of ${site.host}`}
        maxLength={RECIPE_SITE_NAME_MAX}
        value={name}
        onInput={(e) => setName(e.currentTarget.value)}
      />
      <button type="submit" class="btn-primary" disabled={!name.trim() || rename.isPending}>
        {rename.isPending ? 'Saving…' : 'Save'}
      </button>
      <button type="button" class="btn-secondary" onClick={onClose}>
        Cancel
      </button>
      <ErrorLine message={rename.error?.message} />
    </form>
  )
}

const siteNote = ({ connection, search_kind }: RecipeSite): string => {
  if (search_kind !== 'byggvir') return 'Search is not set up'
  if (!connection?.connected) return 'Byggvir collection · public recipes are searched'
  return connection.needs_sign_in
    ? 'The sign-in has ended · only public recipes are searched'
    : 'Signed in · private recipes are searched'
}

/** Signing in goes through the collection's own page, in the person's browser also from the Android app. */
function SignInButtons({
  site,
  onChanged,
  onError,
}: {
  site: RecipeSite
  onChanged: OnChanged
  onError: (message: string | undefined) => void
}) {
  const callbacks = {
    onError: (error: Error) => onError(error.message),
    onMutate: () => onError(undefined),
  }
  const signIn = useMutation({
    ...callbacks,
    mutationFn: async () => window.location.assign(await connectRecipeSiteApi(site.id)),
  })
  const signOut = useMutation({
    ...callbacks,
    mutationFn: async () => {
      await disconnectRecipeSiteApi(site.id)
      await onChanged()
    },
  })
  if (!site.connection) return null
  const { connected, needs_sign_in } = site.connection
  const signInText = connected ? 'Sign in again' : 'Sign in'

  return (
    <>
      {(!connected || needs_sign_in) && (
        <button
          type="button"
          class="btn-secondary"
          aria-label={`${signInText} to ${site.name}`}
          disabled={signIn.isPending}
          onClick={() => signIn.mutate()}
        >
          {signIn.isPending ? 'Opening…' : signInText}
        </button>
      )}
      {connected && (
        <button
          type="button"
          class="btn-secondary"
          aria-label={`Sign out of ${site.name}`}
          disabled={signOut.isPending}
          onClick={() => signOut.mutate()}
        >
          {signOut.isPending ? 'Signing out…' : 'Sign out'}
        </button>
      )}
    </>
  )
}

function SiteRow({
  site,
  onChanged,
  onRemoved,
}: {
  site: RecipeSite
  onChanged: OnChanged
  onRemoved: () => void
}) {
  const [renaming, setRenaming] = useState(false)
  const [signInError, setSignInError] = useState<string>()
  const remove = useMutation({
    mutationFn: async () => {
      await removeRecipeSiteApi(site.id)
      onRemoved()
      await onChanged()
    },
  })

  return (
    <li>
      {renaming ? (
        <RenameForm site={site} onChanged={onChanged} onClose={() => setRenaming(false)} />
      ) : (
        <div class="recipe-sites-row">
          <div class="recipe-sites-text">
            <strong>{site.name}</strong>
            <a href={site.origin} target="_blank" rel="noopener noreferrer">
              {site.host}
            </a>
            <span class="recipe-sites-note">{siteNote(site)}</span>
          </div>
          <SignInButtons site={site} onChanged={onChanged} onError={setSignInError} />
          <button
            type="button"
            class="btn-secondary"
            aria-label={`Rename ${site.name}`}
            onClick={() => setRenaming(true)}
          >
            Rename
          </button>
          <button
            type="button"
            class="btn-secondary"
            aria-label={`Remove ${site.name}`}
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            {remove.isPending ? 'Removing…' : 'Remove'}
          </button>
        </div>
      )}
      <ErrorLine message={signInError} />
      <ErrorLine message={remove.error?.message} />
    </li>
  )
}

const useAddSite = (onChanged: OnChanged) =>
  useMutation({
    mutationFn: async (url: string) => {
      const site = await addRecipeSiteApi(url)
      await onChanged()
      return site
    },
  })

function AddSiteForm({ sites, onChanged }: { sites: RecipeSite[]; onChanged: OnChanged }) {
  const [text, setText] = useState('')
  const [notice, setNotice] = useState<{ kind: 'error' | 'status'; text: string } | null>(null)
  const add = useAddSite(onChanged)

  const handleSubmit = (e: Event) => {
    e.preventDefault()
    const url = siteAddressFromText(text)
    if (url === null) {
      setNotice({ kind: 'error', text: 'That is not a web address.' })
      return
    }
    setNotice(null)
    add.mutate(url, {
      onError: (error) => setNotice({ kind: 'error', text: error.message }),
      onSuccess: (site) => {
        setText('')
        const wasListed = sites.some(({ id }) => id === site.id)
        setNotice({
          kind: 'status',
          text: wasListed ? `${site.name} is already listed.` : `Added ${site.name}.`,
        })
      },
    })
  }

  return (
    <form class="recipe-sites-form recipe-sites-add" onSubmit={handleSubmit}>
      <label for="recipe-site-address">Add a site by its address</label>
      <input
        id="recipe-site-address"
        type="text"
        inputMode="url"
        autocomplete="off"
        placeholder="https://"
        value={text}
        onInput={(e) => {
          setText(e.currentTarget.value)
          setNotice(null)
        }}
      />
      <button type="submit" class="btn-primary" disabled={!text.trim() || add.isPending}>
        {add.isPending ? 'Adding…' : 'Add'}
      </button>
      {notice?.kind === 'error' && <ErrorLine message={notice.text} />}
      {notice?.kind === 'status' && <p role="status">{notice.text}</p>}
    </form>
  )
}

function SuggestionRow({
  suggestion,
  onChanged,
}: {
  suggestion: RecipeSiteSuggestion
  onChanged: OnChanged
}) {
  const { host, origin, recipe_count } = suggestion
  const add = useAddSite(onChanged)
  return (
    <li>
      <div class="recipe-sites-row">
        <div class="recipe-sites-text">
          <a href={origin} target="_blank" rel="noopener noreferrer">
            {host}
          </a>
          <span class="recipe-sites-note">
            {recipe_count === 1 ? '1 recipe' : `${recipe_count} recipes`} in your foods
          </span>
        </div>
        <button
          type="button"
          class="btn-secondary"
          aria-label={`Add ${host}`}
          disabled={add.isPending}
          onClick={() => add.mutate(origin)}
        >
          {add.isPending ? 'Adding…' : 'Add'}
        </button>
      </div>
      <ErrorLine message={add.error?.message} />
    </li>
  )
}

function Suggestions({ onChanged }: { onChanged: OnChanged }) {
  const { data: suggestions = [] } = useQuery({
    queryFn: fetchRecipeSiteSuggestionsApi,
    queryKey: RECIPE_SITE_SUGGESTIONS_KEY,
    refetchOnMount: 'always',
  })
  if (suggestions.length === 0) return null
  return (
    <section>
      <h2>From your log</h2>
      <ul class="recipe-sites-list">
        {suggestions.map((suggestion) => (
          <SuggestionRow key={suggestion.host} suggestion={suggestion} onChanged={onChanged} />
        ))}
      </ul>
    </section>
  )
}

interface SignInResult {
  error: string | null
  signedInTo: string | null
}

/** Finishes a sign-in that the collection's answer handed to this page. `clear` drops what came of it. */
const useSignInResult = (refresh: OnChanged) => {
  const [result, setResult] = useState<SignInResult>(() => ({
    error: callbackErrorText('Byggvir'),
    signedInTo: null,
  }))
  const complete = useCallback(async (code: string, state: string) => {
    const site = await completeRecipeSiteSignInApi(code, state)
    setResult({ error: null, signedInTo: site.name })
    return { success: true }
  }, [])
  const finishing = useOAuthCompletion({
    complete,
    onChanged: refresh,
    provider: 'site',
    providerName: 'Byggvir',
    setError: (error) => setResult((current) => ({ ...current, error })),
  })
  const clear = () => setResult({ error: null, signedInTo: null })
  return { ...result, clear, finishing }
}

function SiteList() {
  const queryClient = useQueryClient()
  // A sign-in started in the Android app ends in the browser, so what it did is read on the way back.
  const { data: sites = [], error, isLoading } = useRecipeSites({ refetchOnReturn: true })
  const [removed, setRemoved] = useState<RecipeSite | null>(null)
  const refresh = useCallback(() => refreshRecipeSites(queryClient), [queryClient])
  const signIn = useSignInResult(refresh)
  const onChanged = () => {
    signIn.clear()
    return refresh()
  }

  const restore = async ({ name, origin, search_kind, sort_order }: RecipeSite) => {
    try {
      const added = await addRecipeSiteApi(origin)
      if (added.name !== name || added.sort_order !== sort_order) {
        await updateRecipeSiteApi(added.id, { ...(added.name !== name && { name }), sort_order })
      }
      if (search_kind !== null && added.search_kind === null) {
        throw new Error(
          `${name} is back in the list, but it did not answer as a collection that can be searched. Remove it and add it again later.`,
        )
      }
    } finally {
      await onChanged()
    }
  }

  return (
    <>
      {signIn.finishing && signIn.signedInTo === null && <p role="status">Finishing the sign-in…</p>}
      {signIn.signedInTo !== null && <p role="status">Signed in to {signIn.signedInTo}.</p>}
      <ErrorLine message={signIn.error ?? undefined} />
      {removed && (
        <UndoBar
          key={removed.id}
          message={`Removed ${removed.name}${removed.connection?.connected ? ' and signed out' : ''}.`}
          onUndo={() => restore(removed)}
          onClose={() => setRemoved(null)}
        />
      )}
      {isLoading && <p role="status">Loading…</p>}
      {error && <ErrorLine message="Your recipe sites could not be loaded. Try again in a moment." />}
      {!isLoading && !error && sites.length === 0 && <p class="recipe-sites-note">No recipe sites yet.</p>}
      {sites.length > 0 && (
        <ul class="recipe-sites-list">
          {sites.map((site) => (
            <SiteRow key={site.id} site={site} onChanged={onChanged} onRemoved={() => setRemoved(site)} />
          ))}
        </ul>
      )}
      <AddSiteForm sites={sites} onChanged={onChanged} />
      <Suggestions onChanged={onChanged} />
    </>
  )
}

/** `/recipe-sites`: the sites whose recipes the food search also looks through. See docs/features/recipes.md. */
export function RecipeSites() {
  return (
    <div class="page page--narrow recipe-sites">
      <h1>Recipe sites</h1>
      {auth.value.token ? (
        <>
          <p class="recipe-sites-note">
            When you search for a food to add to a meal, the sites here that can be searched are searched too.
          </p>
          <SiteList />
        </>
      ) : (
        <p>
          {oauthReturn(window.location.search, 'site') ? (
            <LogInToFinishLink providerName="Byggvir" />
          ) : (
            'Please log in to see your recipe sites.'
          )}
        </p>
      )}
    </div>
  )
}
