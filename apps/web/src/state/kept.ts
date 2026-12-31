import { isEmbedded } from '../embed'
import { hasUnsaved } from '../leaveGuard'
import { auth, storedAuth } from './auth'
import { createKeptAnswers } from './kept-answers'
import { createKeptQueries } from './kept-queries'
import { isPageHeld } from './page-hold'
import { createPageRenewal } from './page-renewal'
import { serverReach } from './server-reach'

/** The account of this page, while it is the browser's too: another tab may have signed out or changed it. */
const keptUser = (): string | undefined => {
  const { token, user } = auth.value
  if (!token || !user) return undefined
  return isEmbedded() || storedAuth().user === user ? user : undefined
}

export const keptAnswers = createKeptAnswers({ now: Date.now, user: keptUser })

export const keptQueries = createKeptQueries({ answers: keptAnswers, reach: serverReach, user: keptUser })

const ASK_TO_REPLACE =
  'This change was made to a copy kept on this device, and the server may have a newer version. Save anyway? That can undo the newer changes. Cancel leaves everything as it is.'

/** Asks the person whether to save what was made from an older version than the server's. */
export const askToReplace = (): boolean => window.confirm(ASK_TO_REPLACE)

export const pageRenewal = createPageRenewal({
  askToReplace,
  busy: () => hasUnsaved() || isPageHeld(),
  kept: keptQueries,
  later: (look) => void setTimeout(look),
  reach: serverReach,
})

/** The account in this page changed: what was still to be kept or shown of the one before goes. */
export const dropKept = (): void => {
  keptAnswers.drop()
  keptQueries.drop()
}

const whenIdle = (run: () => void): void => {
  if ('requestIdleCallback' in window) window.requestIdleCallback(run)
  else setTimeout(run, 2_000)
}

/**
 * Once per page: clears out what is not to be kept any longer, all of it where nobody is signed in, and writes what
 * is queued before the browser may let the page go.
 */
export const lookAfterKept = (): void => {
  whenIdle(() => {
    const user = keptUser()
    if (user) void keptAnswers.tidy(user)
    else if (!auth.value.user) void keptAnswers.forget()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void keptAnswers.flush()
  })
}
