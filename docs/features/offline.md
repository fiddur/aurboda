# Without a connection

The web app, and the web pages inside the Android app, keep what they load on the device, and the app itself with
it. When the server cannot be reached, a page shows that instead of an error, also one that is opened just then, and
a line above it says so:

> No connection to aurboda.net. Showing what was loaded yesterday at 22:10. **Try again**

Where nothing of the page is kept, because it was never opened here or [is never kept](#what-is-kept-and-for-how-long),
the line says that instead.

The line goes away by itself once the server answers, and what the page shows is loaded again. If the server has
something else than what was kept, a page that was opened from the kept copy then starts over where it stood, so
that a form in it has the server's values and not the old ones. It stays as it is if something was typed, chosen or
moved in it, or is running in it, and so does a page that had been loaded from the server before the connection was
lost.

## What works, and what does not

- **Reading works** for every page that was opened on the device before. With a connection nothing is different: the
  server is always asked first, and a kept copy is never shown before its answer. A server that is silent instead of
  away is waited for: a page opens from what is kept after 6 seconds, and has its data up to 15 seconds later.
- **The web app opens**, in a new tab or from the home screen, once [the app itself is kept](#the-app-itself). Any page
  does, also one that was never opened here, which then says that it has nothing to show yet. That needs `https://`:
  browsers do not allow it for a server on plain `http://` (other than `localhost`), where only a page that is
  open already goes on.
- **A page whose code is not on the device yet**, which happens only while the app itself is not kept, says that it
  needs a connection, and opens by itself once there is one.
- **Links that work once** need the connection: resetting a password, confirming an email address, signing in with
  another service, connecting an app. Without one they show the browser's own error page, and are not used up.
- **A day shows only what was loaded for that day** (Timeline, Data, Places, Meals, the journal's "on this day").
  A window that ends today, such as the last 30 days of Sleep, shows the last one that was loaded.
- **Saving does not work, and is not saved up for later.** A save fails at once and says so. What already waited
  for the connection still does: a [journal](journal.md) entry's draft, and a
  [strength session](strength-logging.md) under way.
- **An old copy does not replace newer data unasked.** A save from a page that was opened from what was kept first
  waits for what the server has now. If that is something else, the page asks before it saves; **Cancel** saves
  nothing. Three pages look after this themselves: a journal entry compares versions, the goal editor asks when the
  goal it changes is not the one it started from, and a strength session goes on
  only from its own draft on the device, never from a kept copy. What is only added, such as a new goal or a food in a
  meal, goes into the list as the server has it, and needs no question.
- Pictures, sound recordings and map tiles are not kept, nor are the sounds of [timers](activity-timers.md) in a browser.

## The app itself

A few seconds after a page has loaded with someone signed in, the browser fetches the rest of the app's code, about
500 files and 1.5 MB, and keeps it. That happens again after each new version of the server, and never with the
browser's or the phone's data saver on. The files are the same for everyone and hold nothing of an account, so signing
out leaves them.

With a connection the page always comes from the server, so a new version shows at the first load. The one before stays
whole on the device until all of the new one is there, so a fetch that is cut off does no harm.

## What is kept, and for how long

- What the pages got from the server, in the browser's IndexedDB (database `aurboda-kept`), on the device only.
  Each account has its own; one never sees what was kept for another. Nothing is kept for visitors.
- For at most 60 days since it was last loaded, and no more than 1000 answers or 50 MB of them; the oldest go
  first. An answer over 3 MB is not kept.
- Not kept: the server's administration, access keys, connected apps, sessions, passkeys and other sign-in
  settings, the recovery email, the audit log, an import that is running, previews, and searches made while
  typing.
- **Signing out deletes all of it**, also when a session ends by itself, and so does the next page that is opened
  without anyone signed in. When another account signs in, the first one's goes when its first page has loaded.
  A sign-out in the Android app's own settings, or another account signing in there, deletes it as well.
- An answer that a page cannot show, such as one that an older version of the app kept, is deleted, and the page is
  opened anew without it. Where that does not help, the page says that something went wrong and has a **Reload**
  button.

## For developers

What keeps the answers is in `apps/web/src/state/`:

| File              | What it does                                                                                                          |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- |
| `server-reach.ts` | Whether the server can be reached: `isUnreachable(error)`, and `serverReach`, which probes `/status`                  |
| `kept-answers.ts` | The database: reads, queued writes, tidying, deleting                                                                 |
| `kept-queries.ts` | The TanStack Query persister that keeps answers and shows them, `withKept` for requests outside of it, `NOT_KEPT`     |
| `page-renewal.ts` | When the page is mounted anew after a kept copy (`components/PageMain.tsx` does it), and `page-hold.ts` what stops it |
| `replacing.ts`    | Has every PUT and PATCH from a page with a kept copy wait and ask                                                     |
| `kept.ts`         | The instances the app uses, and whose answers they may keep                                                           |

What keeps the app itself:

| File                               | What it does                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------------------------- |
| `offline-files-plugin.ts`          | Lists the files of a build in `/offline-files.json`                                         |
| `src/state/offline-shell.ts`       | Has the page put them in the cache `aurboda-shell`, and then registers the service worker   |
| `public/sw.js`                     | Answers a page load or a file from that cache when the network does not; never writes to it |
| `src/components/ErrorBoundary.tsx` | Mounts a page that fails to render anew without the kept copies it showed, once, or says so |

The service worker leaves alone what `nginx.conf` sends to the backend. **A new path there** that is opened as a page, or
a new page behind a link that works once, belongs in the lists in `sw.js` (`sw.test.ts` compares them with
`nginx.conf`). **A new file in `public/`** that a page asks for goes in `PLAIN_FILES`, in the plugin and in `sw.js`.

"Cannot be reached" is a request without an answer, or a 502, 503 or 504 that does not have the API's own JSON.
Every other status is an answer and shows as it always did. One failed request is not enough: the server counts as
away only once a probe of `/status` gets no answer either. It is then probed after 2 seconds, and every 15 seconds
while the page is looked at.

A new query is kept without doing anything. What to think of:

- **A key with today's date in it** finds nothing the next day. For a window that ends today, name what stays the
  same: `meta: { kept_as: ['sleepScores', days] }`, the key without its dates and with what tells the windows
  apart. Leave it out where the day matters.
- **What must not be kept**: add the first element of the key to `NOT_KEPT`, or give the one query
  `meta: { keep: false }`. A list with a search field: `meta: keptUnlessSearched(search)`.
- **An error in other words keeps its cause**: `new Error(apiErrorMessage(error, '…'), { cause: error })`. Without it
  the page shows the error instead of the kept copy (`error-causes.test.ts` checks).
- **A query function that makes do without a part that failed** passes an outage on:
  `.catch(unlessUnreachable([]))`. Otherwise "nothing" replaces what was kept.
- **A plain number for `retry`** keeps asking a server that is away: use `retryUpTo(1)`.
- **Something that runs in a page without anything being typed** (a test, a timer, a recording) calls
  `useHeldPage()`, or it is gone when the server is back and the page is mounted anew. So does an open dialog, and an
  editor that is changed by buttons or dragging outside a `<form>`: `useHeldPage(<has edits>)`. Typing, choosing and
  the buttons of a form are seen without it.
- **A PUT or PATCH with axios** is guarded without doing anything. One with `fetch` first awaits
  `pageRenewal.mayReplace(pageRenewal.visit())`. A save that itself makes sure that nothing newer is lost says
  `replaces_knowingly: true` in its axios options.
- **A save that is sent later than the change was made** (after a pause, in a queue, as the page goes) may be sent
  when another page is open. Take `pageRenewal.visit()` when the change is made, and pass it on as
  `from_page: () => page`.
- **A save nobody asked for** (a default carried over, a time zone taken from the browser) does not happen while
  `keptQueries.showsKept(key)` says that what it was decided on is a kept copy.
- **`setQueryData` after a save is kept** like an answer of the server's. What is put in a query while a change is
  still under way is kept once that has succeeded, and not when it fails.
- **A query function whose result changes shape**: raise `KEPT_SHAPE` in `kept-answers.ts`. Nothing that was kept
  before is then read any more.
