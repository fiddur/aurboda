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
} from '../../state/auth'
import {
  type ConfirmView,
  confirmView,
  otherAccountText,
  passkeyErrorText,
  passwordErrorText,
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

function PromptDialog({ user, refusal, answer }: Prompt) {
  const dialog = useRef<HTMLDialogElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const passkey = useRef<HTMLButtonElement>(null)
  const closed = useRef(new AbortController())
  const [view, setView] = useState<ConfirmView | null>(null)
  const [slow, setSlow] = useState(false)
  const [checking, setChecking] = useState<Way | null>(null)
  const [error, setError] = useState<{ way: Way; text: string } | null>(null)
  const signedInAs = auth.value.user
  const { path } = useLocation()
  const openedOn = useRef(path)

  const close = (session: NewSession | null) => {
    if (closed.current.signal.aborted) return
    closed.current.abort()
    dialog.current?.close()
    answer(session)
  }

  useEffect(() => {
    dialog.current?.showModal()
    // Not the first button, which is Cancel until the ways are known: Enter may still be held down.
    dialog.current?.focus()
    const here = { embedded: isEmbedded(), passkeys: 'PublicKeyCredential' in window, refusal }
    fetchConfirmation().then(
      (ways) => setView(confirmView(ways, here)),
      () => setView(confirmView(null, here)),
    )
  }, [])

  useEffect(() => {
    if (signedInAs !== user || path !== openedOn.current) close(null)
  }, [signedInAs, path])

  useEffect(() => {
    const leave = () => close(null)
    window.addEventListener('popstate', leave)
    const timer = setTimeout(() => setSlow(true), LOADING_AFTER_MS)
    return () => {
      window.removeEventListener('popstate', leave)
      clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    const field = password.current ?? passkey.current
    field?.focus()
  }, [view])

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

  const alert = (way: Way) =>
    error?.way === way && (
      <p class="confirm-dialog-error" role="alert" id={`confirm-dialog-${way}-error`}>
        {error.text}
      </p>
    )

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
      {!view && (
        <p class="confirm-dialog-loading" role="status">
          {slow && 'Loading…'}
        </p>
      )}
      {view?.note && <p role="alert">{view.note}</p>}
      {view?.password && (
        <form onSubmit={onSubmit}>
          <input
            class="confirm-dialog-username"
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
    const forget = ({ target, relatedTarget }: FocusEvent) => {
      const left = target === lastFocused.current && !relatedTarget && target !== document.activeElement
      if (left && !prompt.value && !lastFocused.current?.matches(':disabled')) lastFocused.current = null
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

  return open && <PromptDialog key={open.id} {...open} />
}
