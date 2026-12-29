import type { Ref, RefObject } from 'preact'

import { type ConfirmationProvider, OIDC_CONFIRM_PATH } from '@aurboda/api-spec'
import { signal } from '@preact/signals'
import axios from 'axios'
import { useLocation } from 'preact-iso'
import { useEffect, useRef, useState } from 'preact/hooks'

import {
  canConfirmNatively,
  confirmNatively,
  isEmbedded,
  type NativeConfirmRequest,
  readNativeAuth,
} from '../../embed'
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
import { newId } from '../../utils/uuid'
import {
  appErrorText,
  type ConfirmView,
  confirmView,
  NO_ANSWER,
  otherAccountText,
  passkeyErrorText,
  passwordErrorText,
  type Ways,
} from './confirm-view'
import { ErrorText } from './ErrorText'
import { type FocusTarget, giveFocusBack } from './focus-back'
import { OtherWays } from './OtherWays'
import './style.css'

interface Prompt {
  /** Goes with the link to a provider and comes back with the session of that sign-in, which answers no other prompt. */
  id: string
  user: string
  refusal: string
  answer: (session: NewSession | null) => void
}

/** What the page itself waits for, one at a time. */
type Checked = 'password' | 'passkey'
type Way = Checked | 'provider'

/** How signing in went: a new session of the account, or the text that says why not, when there is something to say. */
type Attempt = { session: NewSession } | { failed: string | null }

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

/** The Enter that brought the prompt up may still be held down as the link gets the focus. */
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
  onPress: (provider: ConfirmationProvider) => void
}) {
  if (providers.length === 0) return null
  return (
    <>
      {providers.map((provider, index) => (
        <a
          key={provider.id}
          ref={index === 0 ? first : undefined}
          class={password || passkey ? 'btn-secondary' : 'btn-primary'}
          href={confirmPage(provider.id, { prompt: promptId })}
          target="_blank"
          rel="opener"
          onClick={() => onPress(provider)}
          onKeyDown={keepHeldEnterOut}
        >
          Continue with {provider.display_name}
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

/**
 * In the app, which opens the provider in a browser and answers when the person comes back from there. It
 * does not hear of a tab that was closed, so each can be pressed again.
 */
function AppProviderWays({
  view: { passkey, password, providers },
  first,
  waiting,
  error,
  onPress,
}: {
  view: ConfirmView
  first: Ref<HTMLButtonElement>
  waiting: boolean
  error: string | undefined
  onPress: (provider: ConfirmationProvider) => void
}) {
  if (providers.length === 0) return null
  return (
    <>
      {providers.map((provider, index) => (
        <button
          key={provider.id}
          ref={index === 0 ? first : undefined}
          type="button"
          class={password || passkey ? 'btn-secondary' : 'btn-primary'}
          onClick={() => onPress(provider)}
          onKeyDown={keepHeldEnterOut}
        >
          Continue with {provider.display_name}
          <span class="confirm-dialog-hidden"> (opens in the browser)</span>
        </button>
      ))}
      <p class="confirm-dialog-waiting" role="status">
        {waiting && 'Finish in the browser. This page goes on by itself.'}
      </p>
      {error && <ErrorText way="provider">{error}</ErrorText>}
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
  checking: Checked | null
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
  const [checking, setChecking] = useState(false)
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
      <button type="button" class="btn-primary" onClick={press}>
        {checking ? 'Checking…' : 'Go on'}
      </button>
      {unanswered && <ErrorText way="go-on">{NO_ANSWER}</ErrorText>}
    </>
  )
}

const isConfirmed = async (token: string): Promise<boolean> => {
  try {
    return !!(await fetchConfirmation(token)).confirmed_until
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 401) return false
    throw error
  }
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
  const [otherAccount, setOtherAccount] = useState(() => embedded && readNativeAuth()?.user !== user)
  const [offered, setOffered] = useState(false)
  const [unanswered, setUnanswered] = useState(false)
  const [watch] = useState(() =>
    createSessionWatch({
      found,
      id,
      isConfirmed: (token) => {
        setUnanswered(false)
        return isConfirmed(token)
      },
      offer: setOffered,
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

/** Signing in through the app around the page, of which it answers only what this prompt asked for last. */
const useApp = (user: string) => {
  const last = useRef(0)
  /** Null when this prompt has asked the app for something else since. */
  return async (request: NativeConfirmRequest): Promise<Attempt | null> => {
    const mine = ++last.current
    const reply = await confirmNatively(request)
    if (mine !== last.current) return null
    return 'token' in reply
      ? { session: { is_admin: auth.value.is_admin, token: reply.token, user: reply.username } }
      : { failed: appErrorText(reply.error, user) }
  }
}

const whereAmI = () => {
  const embedded = isEmbedded()
  return {
    appSignsIn: embedded && canConfirmNatively(),
    embedded,
    passkeys: 'PublicKeyCredential' in window,
  }
}

const orText =
  (errorText: (failure: SignInFailure) => string) =>
  (result: { session: NewSession } | SignInFailure): Attempt =>
    'session' in result ? result : { failed: errorText(result) }

function PromptDialog({ id, user, refusal, answer, onLeave }: Prompt & { onLeave: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const passkey = useRef<HTMLButtonElement>(null)
  const provider = useRef<HTMLAnchorElement>(null)
  const appProvider = useRef<HTMLButtonElement>(null)
  const closed = useRef(new AbortController())
  const [place] = useState(whereAmI)
  /** Undefined until the server has answered. */
  const [ways, setWays] = useState<Ways | null>()
  const [checking, setChecking] = useState<Checked | null>(null)
  const [error, setError] = useState<{ way: Way; text: string } | null>(null)
  const [waitingFor, setWaitingFor] = useState<string | null>(null)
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

  const isClosed = () => closed.current.signal.aborted
  const { goOn, offered, otherAccount, setUnanswered, unanswered } = useStoredSession({
    embedded: place.embedded,
    found: close,
    id,
    isClosed,
    user,
  })
  const askApp = useApp(user)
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
        // Another tab confirmed, and this one took its session over, while the request was refused. In the
        // app a session that comes by itself answers no prompt.
        if (answered.confirmed_until && mine.token && !place.embedded) {
          close({ ...mine, token: mine.token, user })
        } else setWays(answered)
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
    (
      password.current ??
      passkey.current ??
      provider.current ??
      appProvider.current ??
      dialog.current
    )?.focus()

  useEffect(() => {
    if (!offering) focusFirstWay()
  }, [ways, offering])

  useEffect(() => {
    // What had the focus is gone. "Go on" does not get it, since a key meant for something else would press it.
    if (!dialog.current?.contains(document.activeElement)) focusFirstWay()
  }, [otherAccount, offering])

  useEffect(() => {
    if (error?.way !== 'password') return
    password.current?.focus()
    password.current?.select()
  }, [error])

  const take = (way: Way, attempt: Attempt) => {
    if ('session' in attempt && attempt.session.user === user) {
      close(attempt.session)
      return
    }
    const text = 'session' in attempt ? otherAccountText(attempt.session.user, user) : attempt.failed
    setError(text ? { text, way } : null)
  }

  const check = async (way: Checked, request: () => Promise<Attempt | null>) => {
    if (checking) return
    setError(null)
    setChecking(way)
    const attempt = await request()
    if (attempt) take(way, attempt)
    if (!isClosed()) setChecking(null)
  }

  const checkPasskey = () => {
    if (!place.appSignsIn) return requestPasskeySession(closed.current.signal).then(orText(passkeyErrorText))
    // The app now waits for the passkey, no longer for a provider.
    setWaitingFor(null)
    return askApp({ method: 'passkey' })
  }

  const openProvider = async ({ id: provider_id, login_hint }: ConfirmationProvider) => {
    setWaitingFor(provider_id)
    setError(null)
    setUnanswered(false)
    if (!place.appSignsIn) return
    const attempt = await askApp({ method: 'provider', provider_id, ...(login_hint && { login_hint }) })
    if (!attempt) return
    setWaitingFor(null)
    take('provider', attempt)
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
                void check('password', () =>
                  requestPasswordSession(user, typed).then(orText(passwordErrorText)),
                )
              }
            />
          )}
          {view?.passkey && (
            <button
              ref={passkey}
              type="button"
              class={view.password ? 'btn-secondary' : 'btn-primary'}
              aria-disabled={checking === 'password'}
              onClick={() => void check('passkey', checkPasskey)}
            >
              Use a passkey
            </button>
          )}
          {errorOf('passkey') && <ErrorText way="passkey">{errorOf('passkey')}</ErrorText>}
          {view && (
            <>
              {place.appSignsIn ? (
                <AppProviderWays
                  view={view}
                  first={appProvider}
                  waiting={waitingFor !== null}
                  error={errorOf('provider')}
                  onPress={(pressed) => void openProvider(pressed)}
                />
              ) : (
                <ProviderWays
                  prompt={id}
                  view={view}
                  first={provider}
                  waitingFor={waitingFor}
                  unanswered={unanswered}
                  onPress={(pressed) => void openProvider(pressed)}
                />
              )}
              <OtherWays user={user} embedded={place.embedded} view={view} />
            </>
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
