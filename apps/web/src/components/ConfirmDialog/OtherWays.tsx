import type { ComponentChildren } from 'preact'

import { useLayoutEffect, useRef, useState } from 'preact/hooks'

import { readNativeAuth } from '../../embed'
import { requestAccountRecovery } from '../../state/api/account-email'
import { startConfirmationWait } from '../../state/api/confirmation'
import { storedAuth } from '../../state/auth'
import { type ConfirmView, LINK_SENT, otherWayErrorText, waitStartedText } from './confirm-view'
import { ErrorText } from './ErrorText'

/** A text and a button. What came of the request takes the place of the button. */
function OtherWay({
  way,
  button,
  running,
  request,
  children,
}: {
  way: string
  button: string
  running: string
  /** Resolves to the text that says what came of it. */
  request: () => Promise<string>
  children: ComponentChildren
}) {
  const pressed = useRef<HTMLButtonElement>(null)
  const result = useRef<HTMLParagraphElement>(null)
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ text: string; hadFocus: boolean } | null>(null)

  useLayoutEffect(() => {
    if (done?.hadFocus) result.current?.focus()
  }, [done])

  const press = async () => {
    if (asking) return
    setAsking(true)
    setError(null)
    try {
      const text = await request()
      setDone({ hadFocus: document.activeElement === pressed.current, text })
    } catch (failure) {
      setError(otherWayErrorText(failure))
    }
    setAsking(false)
  }

  return (
    <>
      <p>{children}</p>
      {!done && (
        <button ref={pressed} type="button" class="btn-secondary" aria-disabled={asking} onClick={press}>
          {asking ? running : button}
        </button>
      )}
      <p ref={result} class="confirm-dialog-waiting" role="status" tabIndex={-1}>
        {done?.text}
      </p>
      {error && <ErrorText way={way}>{error}</ErrorText>}
    </>
  )
}

/** For someone who is logged in and has none of the ways to confirm at hand. */
export function OtherWays({
  user,
  embedded,
  view: { canWait, email, note, waitUntil },
}: {
  user: string
  embedded: boolean
  view: ConfirmView
}) {
  const [open] = useState(!!(note || waitUntil))
  if (!email && !canWait) return null

  /** For the session this browser or app holds: another tab may have renewed it since this one opened. */
  const startWait = async () => {
    const held = embedded ? readNativeAuth() : storedAuth()
    const { wait_until } = await startConfirmationWait(held?.user === user ? held.token : undefined)
    return waitStartedText(wait_until)
  }

  return (
    <details class="confirm-dialog-other" open={open}>
      <summary>Can't do any of these?</summary>
      <div>
        {email && (
          <OtherWay
            way="email"
            button="Email me a link"
            running="Sending…"
            request={() => requestAccountRecovery(user).then(() => LINK_SENT)}
          >
            We email you a link that lets you sign in. Do this step again in the browser where the link opens,
            within 30 minutes of signing in.
          </OtherWay>
        )}
        {waitUntil && <p>{waitStartedText(waitUntil)}</p>}
        {canWait && !waitUntil && (
          <OtherWay way="wait" button="Start the wait" running="Starting…" request={startWait}>
            You can also wait three days. After that, {embedded ? 'this app' : 'this browser'} can go on
            without confirming. We send you a message about it, in case it was not you.
          </OtherWay>
        )}
      </div>
    </details>
  )
}
