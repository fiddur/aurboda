import type { ComponentChildren, Ref } from 'preact'

import { OIDC_CONFIRM_PATH } from '@aurboda/api-spec'
import { signal } from '@preact/signals'
import { useLocation } from 'preact-iso'
import { useEffect, useRef, useState } from 'preact/hooks'

import { isEmbedded } from '../../embed'
import { fetchConfirmation } from '../../state/api/confirmation'
import {
  auth,
  type NewSession,
  requestPasskeySession,
  requestPasswordSession,
  type SignInFailure,
  storedAuth,
} from '../../state/auth'
import { createSessionWatch } from '../../state/confirm'
import { rememberLoginNext } from '../../utils/oidc'
import {
  type ConfirmView,
  confirmView,
  NO_ANSWER,
  otherAccountText,
  passkeyErrorText,
  passwordErrorText,
  type Ways,
} from './confirm-view'
import { type FocusTarget, giveFocusBack } from './focus-back'
import './style.css'

interface Prompt {
  id: number
  user: string
  refusal: string
  answer: (session: NewSession | null) => void
}

type Way = 'password' | 'passkey'

/** A quick answer comes before this, and then nothing flashes by. */
const LOADING_AFTER_MS = 300

const prompt = signal<Prompt | null>(null)
let lastId = 0

/** Opens the prompt; resolves to a new session of `user`, or null when it was cancelled. `refusal` is the server's text. */
export const askToConfirm = (user: string, refusal: string): Promise<NewSession | null> =>
  new Promise((resolve) => {
    const id = ++lastId
    const answer = (session: NewSession | null) => {
      if (prompt.value?.id === id) prompt.value = null
      resolve(session)
    }
    prompt.value = { answer, id, refusal, user }
  })

const ErrorText = ({ way, children }: { way: string; children: ComponentChildren }) => (
  <p class="confirm-dialog-error" role="alert" id={`confirm-dialog-${way}-error`}>
    {children}
  </p>
)

function Loading() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), LOADING_AFTER_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <p class="confirm-dialog-loading" role="status">
      {slow && 'Loading…'}
    </p>
  )
}

const confirmPage = (providerId: string): string =>
  `${OIDC_CONFIRM_PATH}?provider=${encodeURIComponent(providerId)}`

const rememberThisPage = () => {
  const { hash, pathname, search } = window.location
  rememberLoginNext(pathname + search + hash)
}

/** The Enter that brought the prompt up may still be held down as the link gets the focus. */
const keepHeldEnterOut = (e: KeyboardEvent) => {
  if (e.key === 'Enter' && e.repeat) e.preventDefault()
}

/** Each opens in a tab of its own, so that the page under the prompt keeps what was typed there. */
function ProviderWays({
  view: { passkey, password, providers },
  first,
  unanswered,
  onPress,
}: {
  view: ConfirmView
  first: Ref<HTMLAnchorElement>
  unanswered: boolean
  onPress: () => void
}) {
  const [waitingFor, setWaitingFor] = useState<string | null>(null)
  const press = (id: string) => {
    setWaitingFor(id)
    onPress()
  }
  if (providers.length === 0) return null
  return (
    <>
      {providers.map(({ display_name, id }, index) => (
        <a
          key={id}
          ref={index === 0 ? first : undefined}
          class={password || passkey ? 'btn-secondary' : 'btn-primary'}
          href={confirmPage(id)}
          target="_blank"
          rel="opener"
          onClick={() => press(id)}
          onKeyDown={keepHeldEnterOut}
        >
          Continue with {display_name}
          <span class="confirm-dialog-hidden"> (opens in a new tab)</span>
        </a>
      ))}
      <p class="confirm-dialog-waiting" role="status">
        {waitingFor && 'Finish in the new tab. This page goes on by itself.'}
      </p>
      {waitingFor && unanswered && <ErrorText way="provider">{NO_ANSWER}</ErrorText>}
      {waitingFor && (
        <p class="confirm-dialog-here">
          No new tab?{' '}
          <a href={`${confirmPage(waitingFor)}&here=1`} onClick={rememberThisPage}>
            Continue in this tab
          </a>
          <br />
          What you typed here and did not save will be lost.
        </p>
      )}
    </>
  )
}

function PromptDialog({ user, refusal, answer, onLeave }: Prompt & { onLeave: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const passkey = useRef<HTMLButtonElement>(null)
  const provider = useRef<HTMLAnchorElement>(null)
  const closed = useRef(new AbortController())
  const [place] = useState(() => ({ embedded: isEmbedded(), passkeys: 'PublicKeyCredential' in window }))
  /** Undefined until the server has answered. */
  const [ways, setWays] = useState<Ways | null>()
  const [otherAccount, setOtherAccount] = useState(false)
  const [unanswered, setUnanswered] = useState(false)
  const view = ways === undefined ? null : confirmView(ways, { ...place, otherAccount, refusal })
  const [checking, setChecking] = useState<Way | null>(null)
  const [error, setError] = useState<{ way: Way; text: string } | null>(null)
  const signedInAs = auth.value.user
  const { path } = useLocation()
  const openedOn = useRef(window.location.pathname)

  const close = (session: NewSession | null) => {
    if (closed.current.signal.aborted) return
    closed.current.abort()
    // Closing gives the focus back. In a page that is being left, a field that saves when it is left would
    // then save as the page goes, and ask again.
    if (window.location.pathname === openedOn.current) dialog.current?.close()
    else onLeave()
    answer(session)
  }

  useEffect(() => {
    dialog.current?.showModal()
    // Not the first button, which is Cancel until the ways are known: Enter may still be held down.
    dialog.current?.focus()
    const mine = auth.value
    fetchConfirmation(mine.token).then(
      (answered) => {
        // Another tab confirmed, and this one took its session over, while the request was refused.
        if (answered.confirmed_until && mine.token) close({ ...mine, token: mine.token, user })
        else setWays(answered)
      },
      () => setWays(null),
    )
  }, [])

  useEffect(() => {
    if (place.embedded) return
    const look = createSessionWatch({
      found: close,
      isConfirmed: async (token) => {
        setUnanswered(false)
        return !!(await fetchConfirmation(token)).confirmed_until
      },
      refused: auth.value.token,
      stored: () => (closed.current.signal.aborted ? {} : storedAuth()),
      unanswered: () => setUnanswered(true),
      user,
    })
    const onChange = () => {
      setOtherAccount(storedAuth().user !== user)
      void look()
    }
    onChange()
    window.addEventListener('storage', onChange)
    window.addEventListener('focus', onChange)
    document.addEventListener('visibilitychange', onChange)
    return () => {
      window.removeEventListener('storage', onChange)
      window.removeEventListener('focus', onChange)
      document.removeEventListener('visibilitychange', onChange)
    }
  }, [])

  useEffect(() => {
    if (signedInAs !== user || window.location.pathname !== openedOn.current) close(null)
  }, [signedInAs, path])

  useEffect(() => {
    const leave = () => close(null)
    window.addEventListener('popstate', leave)
    // A page that is gone can come back as it was, prompt and all, with the browser's Back.
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('popstate', leave)
      window.removeEventListener('pagehide', leave)
    }
  }, [])

  useEffect(() => {
    const field = password.current ?? passkey.current ?? provider.current
    field?.focus()
  }, [ways])

  useEffect(() => {
    if (error?.way !== 'password') return
    password.current?.focus()
    password.current?.select()
  }, [error])

  const check = async (
    way: Way,
    request: () => Promise<{ session: NewSession } | SignInFailure>,
    errorText: (failure: SignInFailure) => string,
  ) => {
    if (checking) return
    setError(null)
    setChecking(way)
    const result = await request()
    if ('session' in result && result.session.user === user) {
      close(result.session)
      return
    }
    setChecking(null)
    setError({
      text: 'session' in result ? otherAccountText(result.session.user, user) : errorText(result),
      way,
    })
  }

  const onSubmit = (e: Event) => {
    e.preventDefault()
    const typed = password.current?.value ?? ''
    void check('password', () => requestPasswordSession(user, typed), passwordErrorText)
  }

  const alert = (way: Way) => error?.way === way && <ErrorText way={way}>{error.text}</ErrorText>

  return (
    <dialog
      ref={dialog}
      class="confirm-dialog"
      tabIndex={-1}
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-text"
      onClose={() => close(null)}
    >
      <h2 id="confirm-dialog-title">Confirm it's you</h2>
      <p id="confirm-dialog-text">
        This step matters for the safety of your account. Sign in once more to go on. You won't be asked again
        for 30 minutes.
      </p>
      {!view && <Loading />}
      {view?.note && <p role="alert">{view.note}</p>}
      {view?.password && (
        <form onSubmit={onSubmit}>
          <input
            class="confirm-dialog-hidden"
            name="username"
            type="text"
            autoComplete="username"
            value={user}
            readOnly
            tabIndex={-1}
            aria-hidden="true"
          />
          <label for="confirm-dialog-password">Password for {user}</label>
          <input
            ref={password}
            id="confirm-dialog-password"
            name="password"
            type="password"
            required
            autoComplete="current-password"
            aria-invalid={error?.way === 'password'}
            aria-describedby={error?.way === 'password' ? 'confirm-dialog-password-error' : undefined}
          />
          {alert('password')}
          <button type="submit" class="btn-primary" aria-disabled={checking === 'passkey'}>
            {checking === 'password' ? 'Checking…' : 'Confirm'}
          </button>
        </form>
      )}
      {view?.passkey && (
        <button
          ref={passkey}
          type="button"
          class={view.password ? 'btn-secondary' : 'btn-primary'}
          aria-disabled={checking === 'password'}
          onClick={() =>
            void check('passkey', () => requestPasskeySession(closed.current.signal), passkeyErrorText)
          }
        >
          Use a passkey
        </button>
      )}
      {alert('passkey')}
      {view && (
        <ProviderWays
          view={view}
          first={provider}
          unanswered={unanswered}
          onPress={() => {
            setError(null)
            setUnanswered(false)
          }}
        />
      )}
      <button type="button" class="btn-secondary" onClick={() => close(null)}>
        Cancel
      </button>
    </dialog>
  )
}

/** The "Confirm it's you" prompt, mounted once for every page; `askToConfirm` opens it. */
export function ConfirmDialog() {
  const lastFocused = useRef<FocusTarget | null>(null)
  const open = prompt.value

  useEffect(() => {
    const remember = ({ target }: FocusEvent) => {
      if (target instanceof HTMLElement && !target.closest('.confirm-dialog')) lastFocused.current = target
    }
    // A field that saves when it is left would save again, and ask again, after getting the focus back.
    // A button that is disabled while its request runs loses the focus too, and does get it back.
    const forget = () => {
      if (!prompt.value && !lastFocused.current?.matches(':disabled')) lastFocused.current = null
    }
    document.addEventListener('focusin', remember)
    document.addEventListener('focusout', forget)
    return () => {
      document.removeEventListener('focusin', remember)
      document.removeEventListener('focusout', forget)
    }
  }, [])

  useEffect(() => {
    if (!open) giveFocusBack(lastFocused.current, () => document.activeElement === document.body)
  }, [open])

  return open && <PromptDialog key={open.id} {...open} onLeave={() => (lastFocused.current = null)} />
}
