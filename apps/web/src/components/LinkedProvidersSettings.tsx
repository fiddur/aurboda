import type { OidcLink, OidcPublicProvider } from '@aurboda/api-spec'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'preact/hooks'

import { canStartNativeOidc, isEmbedded, readNativeAuth, startNativeOidc } from '../embed'
import {
  apiErrorMessage,
  discoverOidcProvider,
  fetchOidcLinks,
  fetchOidcProviders,
  startOidcLink,
  unlinkOidc,
} from '../state/api'
import { auth, ensureStatusLoaded, oidcDynamicRegistration } from '../state/auth'
import {
  isLastLoginMethod,
  isUsableLink,
  linkPlace,
  oidcErrorMessage,
  unlinkedProviders,
} from '../utils/oidc'
import { AddLoginMethodNotice } from './AddLoginMethodNotice'
import { OidcButtons } from './OidcButtons'
import { SettingsSection } from './SettingsSection'
import './LinkedProvidersSettings.css'

const startLinkInApp = async (providerId: string): Promise<null> => {
  if (!startNativeOidc({ action: 'link', provider_id: providerId })) {
    throw new Error('The app could not start the link')
  }
  return null
}

const formatDate = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never'

function LinkList({
  links,
  loginMethods,
  busy,
  onUnlink,
}: {
  links: OidcLink[]
  loginMethods: number
  busy: boolean
  onUnlink: (id: string, name: string) => void
}) {
  if (links.length === 0) return <p class="no-data">No provider linked yet.</p>
  const isLast = (link: OidcLink) => isLastLoginMethod(link, loginMethods)
  return (
    <>
      <ul class="linked-providers-list">
        {links.map((link) => (
          <li key={link.id}>
            <span>
              <span class="linked-provider-name">{link.provider_display_name}</span>
              <span class="linked-provider-meta">
                {link.email ? `${link.email} · ` : ''}last used {formatDate(link.last_login_at)}
                {isUsableLink(link) ? '' : ' · turned off on this server'}
              </span>
            </span>
            <button
              type="button"
              class="btn-secondary"
              disabled={isLast(link) || busy}
              title={isLast(link) ? 'This is your only way to log in' : undefined}
              onClick={() => onUnlink(link.id, link.provider_display_name)}
            >
              Unlink
            </button>
          </li>
        ))}
      </ul>
      {links.some(isLast) && (
        <p class="unlink-blocked">
          This is your only way to log in: add a passkey or link another provider before unlinking it.
        </p>
      )}
    </>
  )
}

/** Starts linking the provider, with the email the user typed as the provider's login hint. */
const startLinkFor = async (providerId: string, loginHint: string): Promise<void> => {
  if (isEmbedded()) {
    if (!startNativeOidc({ action: 'link', login_hint: loginHint, provider_id: providerId })) {
      throw new Error('The app could not start the link')
    }
    return
  }
  window.location.assign(await startOidcLink(providerId, loginHint))
}

/** Finds the sign-in provider for an email (its domain's own) and starts linking it. */
function FindProvider() {
  const [email, setEmail] = useState('')
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const onSubmit = async (event: Event) => {
    event.preventDefault()
    const typed = email.trim()
    if (!typed) return
    setMessage(null)
    setPending(true)
    try {
      const result = await discoverOidcProvider(typed)
      if (!result.found || !result.provider) {
        setMessage('No sign-in provider was found for that address.')
        setPending(false)
        return
      }
      await startLinkFor(result.provider.id, typed)
      if (isEmbedded()) setPending(false)
    } catch (err) {
      setMessage(apiErrorMessage(err, 'The provider could not be looked up'))
      setPending(false)
    }
  }

  return (
    <form class="find-provider" onSubmit={(event) => void onSubmit(event)}>
      <div class="form-field">
        <label for="find-provider-email">Find the provider for your email</label>
        <input
          id="find-provider-email"
          type="email"
          autoComplete="email"
          placeholder="you@example.org"
          value={email}
          onInput={(event) => setEmail((event.target as HTMLInputElement).value)}
        />
      </div>
      <button type="submit" class="btn-secondary" disabled={pending || email.trim() === ''}>
        {pending ? 'Finding…' : 'Find provider'}
      </button>
      {message && <p class="error">{message}</p>}
    </form>
  )
}

/**
 * Embedded in the app, Link asks the app to run the link (it opens the provider in a browser tab and
 * completes the link with its own session and verifier). Where the app cannot, this says what to do instead.
 */
function LinkButtons({ linkable, findable }: { linkable: OidcPublicProvider[]; findable: boolean }) {
  const place = linkPlace({
    appCanLink: canStartNativeOidc(),
    appUser: readNativeAuth()?.user,
    embedded: isEmbedded(),
    user: auth.value.user,
  })
  if (place.way === 'none') {
    return linkable.length === 0 && !findable ? null : <p class="link-in-browser">{place.reason}</p>
  }
  const start = place.way === 'app' ? startLinkInApp : startOidcLink
  return (
    <>
      <OidcButtons className="oidc-buttons" providers={linkable} start={start} verb="Link" />
      {findable && <FindProvider />}
    </>
  )
}

/**
 * The account's linked single sign-on identities: unlink one (never the last way to log in), link
 * the enabled providers not linked yet, or find one from an email when the server allows that.
 * Absent when the server has no providers, finds none from an email, and nothing is linked.
 */
export function LinkedProvidersSettings({
  linked = false,
  linkError,
  addLoginMethod = false,
}: {
  linked?: boolean
  linkError?: string
  addLoginMethod?: boolean
}) {
  const queryClient = useQueryClient()
  const [error, setError] = useState<string | null>(oidcErrorMessage(linkError))

  useEffect(() => {
    if (linked || linkError) document.getElementById('sign-in-providers')?.scrollIntoView({ block: 'start' })
  }, [linked, linkError])

  useEffect(() => {
    void ensureStatusLoaded()
  }, [])
  const findable = oidcDynamicRegistration.value

  const { data: providers = [] } = useQuery({ queryFn: fetchOidcProviders, queryKey: ['oidcProviders'] })
  const { data, isLoading } = useQuery({ queryFn: fetchOidcLinks, queryKey: ['oidcLinks'] })

  const unlinkMut = useMutation({
    mutationFn: (id: string) => unlinkOidc(id),
    onError: (err) => setError(apiErrorMessage(err, 'The provider could not be unlinked')),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['oidcLinks'] })
      void queryClient.invalidateQueries({ queryKey: ['passkeys'] })
    },
  })

  const links = data?.links ?? []
  if (!isLoading && providers.length === 0 && links.length === 0 && !findable) return null

  const linkable = unlinkedProviders(providers, links)

  const onUnlink = (id: string, name: string) => {
    setError(null)
    if (window.confirm(`Unlink ${name}? You will not be able to log in with it anymore.`)) {
      unlinkMut.mutate(id)
    }
  }

  return (
    <SettingsSection
      id="sign-in-providers"
      class="linked-providers-settings"
      title="Linked sign-in providers"
      description="Log in with an account you already have elsewhere. A linked provider is one more way in, next to your password and passkeys."
      isLoading={isLoading}
    >
      <AddLoginMethodNotice show={addLoginMethod} />
      {linked && !error && <p class="recovery-prompt">The provider is linked. You can now log in with it.</p>}

      <LinkList
        links={links}
        loginMethods={data?.login_methods ?? 0}
        busy={unlinkMut.isPending}
        onUnlink={onUnlink}
      />

      {error && <p class="error">{error}</p>}

      <LinkButtons linkable={linkable} findable={findable} />
    </SettingsSection>
  )
}
