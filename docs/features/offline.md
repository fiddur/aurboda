# Without a connection

The web app, and the web pages inside the Android app, keep what they load on the device. When the server
cannot be reached, a page that is open shows that instead of an error, and a line above it says so:

> No connection to aurboda.net. Showing what was loaded yesterday at 22:10. **Try again**

Where nothing of the page is kept, because it was never opened here or [is never kept](#what-is-kept-and-for-how-long),
the line says that instead.

The line goes away by itself once the server answers, and what the page shows is loaded again. If the server has
something else than what was kept, a page that was opened from the kept copy then starts over where it stood, so
that a form in it has the server's values and not the old ones. It stays as it is if something was typed, chosen or
moved in it, or is running in it, and so does a page that had been loaded from the server before the connection was
lost.

## What works, and what does not

- **Reading works** for every page that was opened on the device before, from any page that is still open. With
  a connection nothing is different: the server is always asked first, and a kept copy is never shown before its
  answer.
- **The web app itself has to be open already.** Loading or reloading the site needs the connection.
- **A page whose code is not on the device yet** says that it needs a connection, and opens by itself once there is
  one.
- **A day shows only what was loaded for that day** (Timeline, Data, Places, Meals, the journal's "on this day").
  A window that ends today, such as the last 30 days of Sleep, shows the last one that was loaded.
- **Saving does not work, and is not saved up for later.** A save fails at once and says so. What already waited
  for the connection still does: a [journal](journal.md) entry's draft, and a
  [strength session](strength-logging.md) under way.
- **An old copy does not replace newer data unasked.** A save from a page that was opened from what was kept first
  waits for what the server has now. If that is something else, the page asks before it saves; **Cancel** saves
  nothing. Two pages look after this themselves: a journal entry compares versions, and a strength session goes on
  only from its own draft on the device, never from a kept copy. What is only added, such as a new goal or a food in a
  meal, goes into the list as the server has it, and needs no question.
- Pictures, sound recordings and map tiles are not kept.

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
  A sign-out in the Android app's own settings deletes it when the app next opens a page.

## For developers

All of it is in `apps/web/src/state/`:

| File              | What it does                                                                                                          |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- |
| `server-reach.ts` | Whether the server can be reached: `isUnreachable(error)`, and `serverReach`, which probes `/status`                  |
| `kept-answers.ts` | The database: reads, queued writes, tidying, deleting                                                                 |
| `kept-queries.ts` | The TanStack Query persister that keeps answers and shows them, `withKept` for requests outside of it, `NOT_KEPT`     |
| `page-renewal.ts` | When the page is mounted anew after a kept copy (`components/PageMain.tsx` does it), and `page-hold.ts` what stops it |
| `replacing.ts`    | Has every PUT and PATCH from a page with a kept copy wait and ask                                                     |
| `kept.ts`         | The instances the app uses, and whose answers they may keep                                                           |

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
- **`setQueryData` does not change what is kept.** Only the server's answer to the query does, so invalidate the
  query after a save, as most pages do.
