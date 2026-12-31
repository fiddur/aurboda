import type { ResolvedAccount } from '@aurboda/api-spec'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useEffect } from 'preact/hooks'

import { followActor, resolveFediverseUrl } from '../../state/api'
import { auth } from '../../state/auth'
import { loginReturningTo } from '../../utils/oidc'
import { TimelineCard } from '../Feed/HomeTimeline'
import { FALLBACK_AVATAR } from '../Feed/TimelineEntryHead'
import { addressHost, FOLLOW_STATE_LABELS, followState, originalHref, uriFromQuery } from './interaction'
import './style.css'

/**
 * `/authorize_interaction?uri=…`: where another fediverse server sends someone from here who wants to
 * follow an account or answer a post there. Opening it only looks the address up: nothing is sent
 * until a button is pressed, since any site can link here.
 */
export function AuthorizeInteraction() {
  const { query } = useLocation()
  const uri = uriFromQuery(query)
  if (uri == null) {
    return (
      <div class="page authorize-interaction">
        <h1>Nothing to open</h1>
        <p>This link names no post or account.</p>
        <FeedLink />
      </div>
    )
  }
  return auth.value.token ? <Resolved key={uri} uri={uri} /> : <SignedOut />
}

const FeedLink = () => (
  <p>
    <a href="/feed">Go to your feed</a>
  </p>
)

function SignedOut() {
  const { route } = useLocation()
  useEffect(() => route(loginReturningTo(window.location), true), [])
  return null
}

function Resolved({ uri }: { uri: string }) {
  const { data, error, isLoading } = useQuery({
    // Dropped on leaving: the card keeps its like and boost state to itself, so a cached lookup
    // would show the state from before them.
    gcTime: 0,
    meta: { keep: false },
    queryFn: () => resolveFediverseUrl(uri),
    queryKey: ['feed', 'resolve', uri],
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: Infinity,
  })

  if (isLoading) {
    return (
      <div class="page authorize-interaction">
        <p>Contacting {addressHost(uri) ?? 'the other server'}…</p>
      </div>
    )
  }
  if (data?.account) {
    return (
      <div class="page authorize-interaction">
        <h1>Follow an account</h1>
        <AccountCard account={data.account} />
        <FeedLink />
      </div>
    )
  }
  if (data?.entry) {
    return (
      <div class="page authorize-interaction">
        <h1>Post from {addressHost(data.entry.actor_uri) ?? 'another server'}</h1>
        <TimelineCard entry={data.entry} tagBasePath="/feed" />
        <FeedLink />
      </div>
    )
  }
  const original = originalHref(uri)
  return (
    <div class="page authorize-interaction">
      <h1>Couldn’t open that address</h1>
      <p class="feed-error" role="alert">
        {error?.message ?? 'The server answered with nothing to show.'}
      </p>
      {original && (
        <p>
          <a href={original} target="_blank" rel="noopener noreferrer">
            Open the original
          </a>
        </p>
      )}
      <FeedLink />
    </div>
  )
}

function AccountCard({ account }: { account: ResolvedAccount }) {
  const queryClient = useQueryClient()
  const follow = useMutation({
    mutationFn: () => followActor(account.actor_uri),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['following'] }),
  })
  const state = followState(account, follow.data)
  const name = account.display_name ?? account.handle ?? account.actor_uri
  return (
    <section class="following-panel">
      <div class="following-row">
        <img
          class="following-avatar"
          src={account.avatar_url ?? FALLBACK_AVATAR}
          alt=""
          width={36}
          height={36}
        />
        <span class="following-ident">
          <span class="following-name">
            {account.url ? (
              <a href={account.url} target="_blank" rel="noopener noreferrer">
                {name}
              </a>
            ) : (
              name
            )}
          </span>
          {account.handle && <span class="following-handle">{account.handle}</span>}
        </span>
        {state === 'none' ? (
          <button
            type="button"
            class="btn-primary"
            onClick={() => follow.mutate()}
            disabled={follow.isPending}
          >
            {follow.isPending ? 'Following…' : 'Follow'}
          </button>
        ) : (
          <span class="authorize-interaction-state" role="status">
            {FOLLOW_STATE_LABELS[state]}
          </span>
        )}
      </div>
      {follow.isError && (
        <p class="following-error" role="alert">
          {follow.error.message}
        </p>
      )}
    </section>
  )
}
