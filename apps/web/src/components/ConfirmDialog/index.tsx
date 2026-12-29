import type { ComponentChildren, Ref, RefObject } from 'preact'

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
import { answeredPrompt } from '../../utils/confirmNotes'
import { rememberLoginNext } from '../../utils/oidc'
import { newId } from '../../utils/uuid'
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
  /** Goes with the link to a provider and comes back with its sign-in, which answers no other prompt. */
  id: string
  user: string
  refusal: string
  answer: (session: NewSession | null) => void
}

type Way = 'password' | 'passkey'

/** A quick answer comes before this, and then nothing flashes by. */
const LOADING_AFTER_MS = 300

const prompt = signal<Prompt | null>(null)

/** Opens the prompt; resolves to a new session of `user`, or null when it was cancelled. `refusal` is the server's text. */
export const askToConfirm = (user: string, refusal: string): Promise<NewSession | null> =>
  new Promise((resolve) => {
    const id = newId()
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

const confirmPage = (provider: string, how: { prompt: string } | { here: '1' }): string =>
  `${OIDC_CONFIRM_PATH}?${new URLSearchParams({ provider, ...how })}`

const rememberThisPage = () => {
  const { hash, pathname, search } = window.location
  rememberLoginNext(pathname + search + hash)
}

/** An Enter that was pressed elsewhere may still be held down as a link or a button gets the focus. */
const keepHeldEnterOut = (e: KeyboardEvent) => {
  if (e.key === 'Enter' && e.repeat) e.preventDefault()
}

/** Each opens in a tab of its own, so that the page under the prompt keeps what was typed there. */
function ProviderWays({
  prompt: promptId,
  view: { passkey, password, providers },
  first,
  waitingFor,
  unanswered,
  onPress,
}: {
  prompt: string
  view: ConfirmView
  first: Ref<HTMLAnchorElement>
  /** The provider that was opened last. */
  waitingFor: string | null
  unanswered: boolean
  onPress: (providerId: string) => void
}) {
  if (providers.length === 0) return null
  return (
    <>
      {providers.map(({ display_name, id }, index) => (
        <a
          key={id}
          ref={index === 0 ? first : undefined}
          class={password || passkey ? 'btn-secondary' : 'btn-primary'}
          href={confirmPage(id, { prompt: promptId })}
          target="_blank"
          rel="opener"
          onClick={() => onPress(id)}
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
          <a href={confirmPage(waitingFor, { here: '1' })} onClick={rememberThisPage}>
            Continue in this tab
          </a>
          <br />
          What you typed here and did not save will be lost.
        </p>
      )}
    </>
  )
}

function PasswordWay({
  user,
  field,
  error,
  checking,
  onSubmit,
}: {
  user: string
  field: RefObject<HTMLInputElement>
  error: string | undefined
  checking: Way | null
  onSubmit: (password: string) => void
}) {
  const submit = (e: Event) => {
    e.preventDefault()
    onSubmit(field.current?.value ?? '')
  }
  return (
    <form onSubmit={submit}>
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
        ref={field}
        id="confirm-dialog-password"
        name="password"
        type="password"
        required
        autoComplete="current-password"
        aria-invalid={!!error}
        aria-describedby={error && 'confirm-dialog-password-error'}
      />
      {error && <ErrorText way="password">{error}</ErrorText>}
      <button type="submit" class="btn-primary" aria-disabled={checking === 'passkey'}>
        {checking === 'password' ? 'Checking…' : 'Confirm'}
      </button>
    </form>
  )
}

/** In the place of the ways, when this browser's session was confirmed for something else. */
function GoOn({ goOn, unanswered }: { goOn: () => Promise<void>; unanswered: boolean }) {
  const button = useRef<HTMLButtonElement>(null)
  const [checking, setChecking] = useState(false)
  useEffect(() => button.current?.focus(), [])
  const press = async () => {
    setChecking(true)
    await goOn()
    setChecking(false)
  }
  return (
    <>
      <p id="confirm-dialog-text" role="alert">
        You have confirmed it's you in another tab. Go on with what you started here?
      </p>
      <button ref={button} type="button" class="btn-primary" onClick={press} onKeyDown={keepHeldEnterOut}>
        {checking ? 'Checking…' : 'Go on'}
      </button>
      {unanswered && <ErrorText way="go-on">{NO_ANSWER}</ErrorText>}
    </>
  )
}

const forgetAnswer = (id: string) => {
  if (answeredPrompt.get() === id) answeredPrompt.set(null)
}

/** What the prompt has to know of the session this browser has stored, which another tab may change. */
const useStoredSession = ({
  id,
  user,
  embedded,
  isClosed,
  found,
}: Pick<Prompt, 'id' | 'user'> & {
  embedded: boolean
  isClosed: () => boolean
  found: (session: NewSession) => void
}) => {
  const [otherAccount, setOtherAccount] = useState(false)
  const [offered, setOffered] = useState(false)
  const [unanswered, setUnanswered] = useState(false)
  const [watch] = useState(() =>
    createSessionWatch({
      forgetOwnSignIn: () => forgetAnswer(id),
      found,
      isConfirmed: async (token) => {
        setUnanswered(false)
        return !!(await fetchConfirmation(token)).confirmed_until
      },
      offer: setOffered,
      ownSignIn: () => answeredPrompt.get() === id,
      refused: auth.value.token,
      stored: () => (isClosed() ? {} : storedAuth()),
      unanswered: () => setUnanswered(true),
      user,
    }),
  )

  useEffect(() => {
    if (embedded) return
    const onChange = () => {
      setOtherAccount(storedAuth().user !== user)
      void watch.look()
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

  return { goOn: watch.goOn, offered, otherAccount, setUnanswered, unanswered }
}

function PromptDialog({ id, user, refusal, answer, onLeave }: Prompt & { onLeave: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const passkey = useRef<HTMLButtonElement>(null)
  const provider = useRef<HTMLAnchorElement>(null)
  const closed = useRef(new AbortController())
  const [place] = useState(() => ({ embedded: isEmbedded(), passkeys: 'PublicKeyCredential' in window }))
  /** Undefined until the server has answered. */
  const [ways, setWays] = useState<Ways | null>()
  const [checking, setChecking] = useState<Way | null>(null)
  const [error, setError] = useState<{ way: Way; text: string } | null>(null)
  const [waitingFor, setWaitingFor] = useState<string | null>(null)
  const signedInAs = auth.value.user
  const { path } = useLocation()
  const openedOn = useRef(window.location.pathname)

  const close = (session: NewSession | null) => {
    if (closed.current.signal.aborted) return
    closed.current.abort()
    forgetAnswer(id)
    // Closing gives the focus back. In a page that is being left, a field that saves when it is left would
    // then save as the page goes, and ask again.
    if (window.location.pathname === openedOn.current) dialog.current?.close()
    else onLeave()
    answer(session)
  }

  const { goOn, offered, otherAccount, setUnanswered, unanswered } = useStoredSession({
    embedded: place.embedded,
    found: close,
    id,
    isClosed: () => closed.current.signal.aborted,
    user,
  })
  /** What was started here comes first; should it fail, the offer still stands. */
  const offering = offered && !checking
  const view = ways === undefined ? null : confirmView(ways, { ...place, otherAccount, refusal })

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

  const focusFirstWay = () =>
    (password.current ?? passkey.current ?? provider.current ?? dialog.current)?.focus()

  useEffect(() => {
    if (!offering) focusFirstWay()
  }, [ways, offering])

  useEffect(() => {
    // The link that had the focus is gone.
    if (!dialog.current?.contains(document.activeElement)) focusFirstWay()
  }, [otherAccount])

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

  const errorOf = (way: Way) => (error?.way === way ? error.text : undefined)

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
      {offering ? (
        <GoOn
          goOn={() => {
            setError(null)
            return goOn()
          }}
          unanswered={unanswered}
        />
      ) : (
        <>
          <p id="confirm-dialog-text">
            This step matters for the safety of your account. Sign in once more to go on. You won't be asked
            again for 30 minutes.
          </p>
          {!view && <Loading />}
          {view?.note && <p role="alert">{view.note}</p>}
          {view?.password && (
            <PasswordWay
              user={user}
              field={password}
              error={errorOf('password')}
              checking={checking}
              onSubmit={(typed) =>
                void check('password', () => requestPasswordSession(user, typed), passwordErrorText)
              }
            />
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
          {errorOf('passkey') && <ErrorText way="passkey">{errorOf('passkey')}</ErrorText>}
          {view && (
            <ProviderWays
              prompt={id}
              view={view}
              first={provider}
              waitingFor={waitingFor}
              unanswered={unanswered}
              onPress={(providerId) => {
                setWaitingFor(providerId)
                setError(null)
                setUnanswered(false)
              }}
            />
          )}
        </>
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
