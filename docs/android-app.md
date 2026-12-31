# Android App Architecture

The Android app (`apps/android`, Jetpack Compose) is a **hybrid** of native
screens and embedded web views. Device-bound features stay native; read- and
config-heavy screens are embedded from the web app so we don't maintain two
implementations of the same UI.

## Navigation

A bottom navigation bar (`ui/screens/BottomBar.kt`, tabs in `AppState.kt`'s `MainTab`) has up to five
places [the user chooses](features/menu.md#the-bottom-bar-of-the-android-app), and **More** last:

| Tab                  | Kind               | Why                                                                                  |
| -------------------- | ------------------ | ------------------------------------------------------------------------------------ |
| Home, by default     | Embedded           | Web `/` (the dashboard)                                                              |
| Add, by default      | Native             | Native date/time pickers, offline entry queue; skips `list` data fields (#1316)      |
| Feed, by default     | Embedded           | Web `/feed`                                                                          |
| Sync, by default     | Native             | Health Connect permissions, background sync management, phone sensors                |
| Any other menu entry | Embedded or native | A web page, or the native [Live sensors](#live-sensors) and Account & server screens |
| More                 | Hub                | Native list of everything else (`ui/screens/MoreScreen.kt`)                          |

The choice is `app_tabs` in the user settings, a list of menu paths and of the app's own screens (`app:sync`, `app:live`,
`app:account`; `APP_SCREENS` in `packages/api-spec/src/menu.ts`). `bottomBarItems` makes the bar of it: it looks each entry up in the
generated `appTabLinks` for its name and icon, and leaves out hidden pages, admin pages for others, and entries this
version of the app does not know. A place is a `MoreDestination`, the same type More pushes, so one composable
(`DestinationPage`) draws it on a tab (`MainTab.Place`) and inside More. Home, Add, Feed, Sync and More have Material icons, every
other place its emoji from the menu.

The app opens on the first tab (`startTab`): Home until something else is put first, and the More hub when the bar has no other
place. Right after a sign-in the choice is not known yet, so it opens on the usual first tab and moves to the user's when the settings
arrive, unless another tab or a link was opened meanwhile or the first read failed.

Where this page says the Home, Add, Feed or Sync tab, the same screen is under More when the user took it off the bar.

This bar stands in for the one the web shows [at the bottom of a narrow
screen](features/menu.md#the-bar-at-the-bottom-of-a-narrow-screen), which embedded pages leave out; its Add tab stands in for
the web's Quick capture.

The Add tab's Activity form starts with **Log a strength session**, which opens the web
[strength session page](features/strength-logging.md) (`/strength/workouts`) in the More tab's web view:
sets are logged there, not natively. The form's data fields are sent as the type's `data_schema`
declares them (numbers as JSON numbers, a decimal comma accepted, booleans as booleans); a number
field that does not parse, or falls outside the field's `min` and `max` ("Must be between 0 and 10"),
is marked on the field and nothing is sent. A queued entry whose values are strings (the older queue
format) is converted with the cached activity types when it is sent.

As on the web form, a **When** choice under the activity type decides the rest of the form and the
one button's label. Picking a type chooses the When last used for that type on this device
(`AddWhenStore`; the web form keeps its own, per account), or Starting now the first time; a choice made by hand
stays when a type is picked, until a save. A choice counts as used once its entry is queued. Times
nobody has set are those of the moment a type or a When is chosen or the app is shown again, and
logging out forgets the choices. **Starting now** shows no time fields and its button says **Start
timer**: it queues an activity that starts at the moment of the tap, has no end and carries
`in_progress: true` in its data, the same activity `POST /activities/start` would make (see
[activity timers](features/activity-timers.md)), so a timer starts offline too and is stopped on
Home or from a timer widget. **Earlier** asks for **Started** (an hour ago) and **Ended** (now) and
shows the length under them, or "The end is before the start", which then also stops a submit. **A
moment** asks for one **Time** and sends no end, for something with no length like a coffee or a
pill. Both say **Add activity**. Pressed with no type, the button says "Choose what you are doing
first." After a save the When choice stays until a type is picked, and the times go back to their
defaults.

As on the web form, the Activity form has **With** and **Comment**, the Comment field folded behind
**Add a comment** until it is wanted (and folded again after a save). **With** opens a checklist of
your [people](features/people.md) (archived ones left out, at most 20), cached so it works offline
after one successful load and refreshed when the tab opens and by the background sync, which an
open tab picks up; with no people it only says "Add people on the People page", since people are
created on the web. **Comment**
is posted as a comment (a note) on the new activity once it is saved. A queued activity keeps both: when it is sent the activity goes first, its id is stored in the
queued entry, and then the comment is posted, so a comment that fails is retried on its own and never
creates a second activity. Such an entry shows as "Comment for" and its type in the pending list, and the
form says "Activity added. The comment will be sent later." If the server adds the activity but does not
say which one, the comment cannot be attached: the entry is kept as refused, saying so, and a sync never
sends it again (the answer would be the same); the comment is added on the web.

An entry's own id goes with the activity (`AddActivityBody.id`), so sending it again after a lost answer
cannot add it twice, and while one sender (the form, **Retry**, the background sync or the treadmill
log) is sending an entry, the others leave it alone. A **Retry** or an edited time that was left out
for that says "Being sent, try again in a moment" at the top of the pending list; an entry that was
sent while its time was being edited says "Already sent, with its old time", until another entry is
queued.
**Edit time** gives the entry a new id, since the edited entry is a new activity to the server: after a
lost answer that can leave the first one there too, where it shows and can be deleted.

The pending list follows the queue as it changes: an entry queued by a submit, marked failed, or sent
by Retry or by the background sync shows up or goes away without leaving the tab.

**Whose an entry is.** An entry names the account it was added for (`PendingEntry.account`: the server's
address and the user name) and is listed and sent only while the app is signed in to that account. After a
sign-out it waits on the phone, also while another account is signed in. Once its own account is signed in again
it is back in the list, and the next background sync or **Retry** sends it. **Account & server** says how many
entries wait for which other account, never what is in them, with **Delete**. When the user name is the signed-in
one and only the server's address differs, **Move to this account** is there too, for a server that got another
address, also when nothing waits but a widget on the home screen was set up at that address and is not now
(`accountsWithWidgetSettings`). The [timer widgets](#activity-timer-widgets)' timers that are still to be sent are
counted, moved and deleted with them, and so are the readings of the [phone sensors](#phone-sensors), which it counts
apart ("1 entry and 40 sensor readings wait for …"). A treadmill session is the account's that was signed in when the
belt started. If the app was signed out then, it is the account's that is signed in when the session ends, or last was
(`CredentialsManager.lastAccount`: signing out removes the token and keeps the server and the user name). Its note on
the **Live** screen is the same account's, and **Move to this account** brings it along. What a version that did not
name the account left queued goes to the account signed in at the update or, with none, to the first one to sign in
after it.

Like the web Add data form, the Add tab offers the built-in catalogues. The activity type picker lists
the [activity type catalogue](features/activity-type-catalog.md)'s types not in use yet under
**Built-in**, after your own (matched by name, display name or alias; variants are not listed), and a
picked one shows its fields at once; saving the activity adds the type. The metric picker lists the
[metric catalogue](features/metric-catalog.md)'s metrics not in use yet under **Catalogue**, and a
catalogue metric gets a **Unit** choice next to the value, offering the same units as the web form,
the unit the metric is stored in preselected. A unit is sent only when another one is picked, and a
queued metric keeps it. Both catalogues are cached, so the pickers offer them offline after one
successful load; after logging a type or metric not in use yet, the tab reloads the lists, whether it was
sent at once, by **Retry** in the pending list, or by the background sync.

All these lists (your types and metrics, both catalogues, your people; `ActivityTypeCache.kt`) are those of the account
that is signed in, or last was: they stay through a sign-out, are emptied when another account signs in, and are only
ever stored through `CredentialsManager.whileSignedInTo`, so a load that was under way for one account does not leave its
lists to the next. The timer widgets read their types and timers from them too, so their sync fetches the types when none
are kept (`refillActivityTypes`).

There are far more web pages than fit on a bottom bar, so the **More** tab is a
hub (`MoreScreen.kt`, `moreMenu`) that shows the web's phone menu (☰). Its sections are not kept by
hand: the menu is defined once, in `packages/api-spec/src/menu.ts`, and `pnpm generate` writes it as
Kotlin (`net.aurboda.api.menu`, in `generated/kotlin/…/menu/NavMenu.kt`), which the hub is built
from. So **Log**, **Training**, **Explore**, **Sharing** and **Setup** hold the same pages, in the
same order, as on the web; each entry opens that web page in an embedded WebView. As on the web the
sections open and close, closed at first, and which are open is remembered on the device
(`MenuSectionsStore`, `AppState.openMenuSections`). An entry that is also on the bottom bar — **Feed**,
under Sharing, by default — switches to its tab instead of opening the page inside More.

Around the sections sit the entries only the app has. On top is **Notifications** (the web
`/notifications` page, see [Notifications](features/notifications.md)), then **Home** and **Add** while they are not on the bottom bar, and under them the
[pages the user pinned](features/menu.md#pinning-pages), with their icons; **Reminders** is under
Setup, as in the web menu (see [Reminders](features/reminders.md)); at the bottom **Help & support** and
**Settings** (in the web menu's footer), the **Audit log** (reached from Settings on the web), and
the native-only screens: **Sync** while it is not on the bottom bar, **Live** sensors ([BLE](#live-sensors)) and
**Account** (server URL, logout). Every other entry is listed whether it is on the bar or not. The admin-only entries (**Admin**, under
Setup) show only to admins, as on the web: the app learns it from `is_admin` in `GET /user/settings/menu`
(`AppState.isAdmin`, unknown and so hidden until the server has answered once) and hands it to embedded
pages through the auth bridge, where the web admin pages read it. Selecting an entry pushes it in place; the system back gesture returns
to the hub (after any embedded page has exhausted its own WebView history), and so does tapping
**More** on the bottom bar again. The pushed sub-page lives in `AppState.moreDestination` rather
than inside `MoreScreen`, so `selectTab` can clear it — otherwise the hub would be unreachable from
a sub-page. To change the menu, change `menu.ts`: the web and the app follow.

The pinned pages are `pinned_pages` in the user settings: `visibleMoreMenu` looks each up among the entries left in the
sections and puts it in `MoreMenu.pinned`, so a hidden, unknown or (for others) admin-only page does not show. A pinned
page that is on the bottom bar switches to its tab, as its entry in its section does. Pages are pinned on the web's Settings page, which the app embeds; the
hub has no stars.

A section left with one page is that page's own row, and is left out when the page shows pinned (`moreEntries`).
Under the sections, **Customize menu** opens the web's Settings page at its Menu section (`/settings#menu`); it
says how many pages are hidden (`hiddenMenuPageCount`, the number that section shows). Closing the page reads the menu
settings again, so the hub follows what was changed there.

Both the hub and the bottom bar follow the [pages the user hid from the menu](features/menu.md)
(`hidden_pages` in the user settings). `visibleMoreMenu` leaves out each web entry whose path is
hidden and any section left empty; the native Sync, Live and Account screens and the never-hidden pages
(`menuAlwaysShown`: Notifications, Settings, Help, …) always stay. The More hub's single **Data
sources** entry is the web's Data sources overview (`/data-sources`), so it follows that switch. On
the bottom bar `bottomBarItems` drops a chosen page that is hidden, which keeps its place in the setting. Hiding only
removes the entry: a notification or widget link still opens the page. The app holds the last lists
it knows in `AppState.hiddenPages`, `AppState.pinnedPages` and `AppState.appTabs`, and `is_admin` in `AppState.isAdmin`, fetched with
`GET /user/settings/menu` (`fetchMenuSettings`; a server from before that route answers 404, and the
app then reads the same fields from `GET /user/settings`) when the main screen starts
or resumes, when a tab is tapped (so leaving Home after
[tailoring the menu](features/menu.md#choosing-by-what-you-track) in its guide is enough) and when an embedded page (such as
Settings, where the switches are) is closed, and when an embedded page [says that it changed them](#following-a-change-of-the-menu).
A failed fetch keeps the last lists. They are also kept on the device
(`MenuSettingsStore`, with the user and server they belong to, cleared by logging out), so the bar and the hub are right from
the first frame and without a connection. Before the first fetch nothing is hidden or pinned and the bar has the usual tabs.

A tab that is taken off the bar while it is showing stays open, with **More** marked, until another tab is tapped.

Tapping **Home** or another embedded tab while already on it reloads that tab's root page in
a fresh WebView (with fresh history): `selectTab` bumps `AppState.tabReselections`
when the current tab is tapped again, and the embedded tabs are wrapped in a `key` with it.
The native tabs are not reset, so a half-filled form survives an accidental tap.

A notification or widget link to **Feed** or **Add** (`TAB_FEED`, `TAB_ADD`) goes to its tab when it is on the bar and otherwise
opens it inside More, on a cold start too (`AppState.open`). Neither reloads a page already showing. A
link that names a More page is the exception: it always loads that page (see
below).

A tab can move from embedded to native later (e.g. if the feed becomes a heavily
used, interaction-rich screen) without affecting the other tabs.

### Rotation and recreation

`MainActivity` handles rotation, resizing and keyboard changes itself (`android:configChanges` in the
manifest): nothing is rebuilt, so an embedded page keeps its state, route and history. A light/dark
switch, a font size or language change, and a task restored after the system killed the process still
rebuild the activity. `rememberAppState` then restores the saved tab and More destination (a restored
place wins over the deep link the app was started with), and the embedded page reloads at the URL it was
showing. Only a page of the signed-in server comes back this way, and never a sign-in or one-time page
(`restorablePageUrl`); otherwise the destination's own page loads. The page's back history is not kept:
back on a restored page other than the destination's own first goes to the destination's page, and the
next back leaves it. Signed
out, the saved place is dropped and the login screen shows; only a [shared recipe](#shared-recipe-pages)
is kept for the login (`navigationToRestore`). An embedded page's saved URL is kept per
account, so the same account signing in again in that restored task finds its tab on the page it was
showing, and another account does not.

`uiMode` is left out of `configChanges` on purpose: an embedded page's `prefers-color-scheme` follows
the theme its WebView was built with, and that theme is not resolved again unless the activity is
rebuilt.

## Shared recipe pages

`MainActivity` is a share target for `text/plain` (`ACTION_SEND`), so the browser's **Share** offers Aurboda
for a page. The share opens the embedded [`/meals/share`](features/recipes.md#sharing-a-page-to-aurboda) in
the More tab, where the recipe is added to a meal.

Any app can send a share, so only one thing of it is passed on: the first `https://` address in the first
4000 characters of the shared text, encoded as the `url` parameter of that one page (`sharedRecipeLink` in
`AppState.kt`). The rest of the text, a subject, files and `http://` addresses are not. A text without such an address opens the page empty,
which asks for one; a share without any text only opens the app.

The shared text is removed from the intent once taken, so neither a rebuilt activity nor a task reopened from
Recents repeats the share. Signed out, the login screen comes first and the share page after it. A token that
the server turns out to refuse logs the app out and drops the share, which then has to be made again.

## Notifications

The phone shows the server's [notifications](features/notifications.md) that are meant for
push. The server decides what is pushed: each notification type has its own **Push** switch,
set on the web Settings page under Notifications. The app only delivers them. The web page's
"Push in this browser" part ([browser push](features/notifications.md#browser-push)) is hidden in
the app's embedded pages: push in the app is native, so there is nothing to add there.

**The device switch.** "Notifications on this device" on the Account screen turns delivery on
or off for this phone. Turning it on requests `POST_NOTIFICATIONS` (Android 13+) and schedules
the poller; "Choose which kinds" opens the embedded `/settings#notifications` page. When the
switch is on but Android's app-level notification permission is off (nothing would be shown),
the Account screen shows a warning with a button into the system notification settings,
re-checked on every resume. On launch, `AutoEnablePostNotifications` turns the switch on by
itself, requesting the permission, when the user never made an explicit choice and the server
pushes at least one type (`GET /notifications/types`, any `push`). An explicit "off" is never
overridden, and a denied request records "off" so the user isn't re-prompted every launch.

**The poll.** There is no FCM (the app ships on F-Droid): `NotificationWorker` is a periodic
WorkManager job, every 15 minutes, that reads `GET /notifications?push_only=true&unread_only=true`
after a stored high-water mark, one per account. The pure, unit-tested `decideCentralNotifications`
(`CentralNotifications.kt`) picks the notifications created after the mark; an account's first run on
the phone only records it, so turning delivery on or signing in to one more account doesn't dump the
backlog. All it shows is a `confirm_wait` of the last three days, which has to reach every device. (The old post
poller's mark seeds it after an upgrade, so nothing that arrived since its last run is lost, and
`claimUnnamedMarks` gives the marks of a version that kept one per phone to the account that was signed in, or else to
the first to sign in.) One poll shows the newest
8 of them, and with those every `confirm_wait` (`notificationsOfOnePoll`). After a background
sync succeeds, `SyncWorker` asks for one extra poll a minute later (`NotificationWorker.checkSoon`):
an auto-share announces itself shortly after the activity lands and shares after the rule's
wait, 10 minutes by default, which is shorter than the poll interval. The periodic poll and
`checkSoon` are two unique works, so they share one lock and never post the same notification
at once. A [reminder](features/reminders.md) should arrive on time too, so after each successful
poll the worker reads `GET /reminders` and, when `next_due_at` is set, schedules one more poll a
minute after it (`NotificationWorker.scheduleReminderPoll`, the time and delay from the pure
`nextReminderPoll` in `ReminderPoll.kt`): a third unique work with its own name, so it and
`checkSoon` never cancel each other. It is replaced each time, except while an earlier extra poll
still waits (its time is kept as `reminderPollAt`): a poll between a reminder's time and the server
tick that raises it already reads the next day's time, and must not push that reminder's poll away. A failed read schedules nothing and
never fails the poll. Turning post notifications off cancels the extra poll and forgets its time.

**Keeping the shade current.** Every poll also re-reads the server notifications still in the
shade: their server id and a key of what they show (title, body, link and actions,
`notificationContentKey`) ride in the notification's extras, and
`GET /notifications?push_only=true&ids=…` answers their current state. The pure
`reconcileShownNotifications` withdraws the ones read elsewhere (the web bell, **Mark all read**)
or no longer on the server, and reposts the revised ones under the same Android id without
alerting again (`setOnlyAlertOnce`): a pending auto-share turns into "was shared" or "will not be
shared" and loses its "Don't share" button. A server that predates `ids` ignores it and answers
notifications that were not asked for; the app then leaves the shade alone. Notifications posted
before this version carry no extras and are left as they are.

**Signing out.** When the app is signed out, by **Log Out**, by a change of server or because the server
refused its token ([Refused tokens](#refused-tokens-and-read-only-accounts)), everything it has shown for the
account leaves the shade, and the same when another account signs in (`clearAccountNotifications`, called where
`CredentialsManager` clears or replaces the account). A new token of the same account changes nothing. What is
ongoing stays: the notification of a running timer, which its widget still shows too, and those of the sensors,
the phone sensors and the timer sounds. So does "Signed out of Aurboda". When another account signs in, the running
timer's notification and its sounds go too ("Whose a timer is" under [Activity timer widgets](#activity-timer-widgets)).
The other [home-screen widgets](#home-screen-widgets) stop showing the account's values. A poll or an action button that was under
way shows nothing afterwards: it posts through `CredentialsManager.whileSignedInTo`, under the same lock as the
sign-out and only while the app is signed in to the account it asked for (server and user name). What it did not
get to show is not marked as seen, so it comes after that account's next sign-in, also when another account was signed
in meanwhile: each account has its own mark. What was already shown does not come back; it is still on the
Notifications page. A poll that ends with nobody signed in clears once more, since Android lists a notification only a moment
after it was posted. Entries of the Add tab that were not sent yet wait for their account ("Whose an entry is" under
[Navigation](#navigation)).

**Showing one.** Each notification shows its title and body on a channel per notification
group (`notifications_<group>`, named after the group, e.g. "Feed"; a type the server lists
without a group, or one unknown to it, goes to "Other"), so the user can mute a group in
Android's settings. Tapping it opens its link — `/feed` on the Feed tab (inside More when Feed is not on the bottom bar), any other site path as
an embedded page in the More tab, `/notifications` when there is none — and marks it read
(`EXTRA_NOTIFICATION_ID`, validated as a UUID since the activity is exported). The
notification's action buttons (e.g. "Don't share" on a pending auto-share) run on the server
through `NotificationActionReceiver` (`POST /notifications/{id}/actions/{key}`); on success the
notification goes away, on failure it is replaced by one saying the action failed.

**Unread badge.** The More tab's icon and its Notifications row show the number of unread in-app
notifications (`unread_count`, "9+" above nine), refreshed when the app resumes, when More is
selected, and when a page opened from More is closed. With Notifications on the bottom bar the number is on
that tab instead of More, and is refreshed when any tab is tapped.

**Older servers.** A server without `/notifications` answers 404. Then the worker falls back to
the old post notifier: it fetches `/feed/following` and `/feed/timeline` and `decideNotifications`
(`PostNotifications.kt`) notifies posts newer than its own high-water mark (judged by
`received_at`), from a followed actor whose `notify_on_post` bell is on, and not a reply to
someone else, plus posts the user is involved in (a reply to their post, a Mention of them).
Tapping one opens Feed the same way. Auto-enable likewise falls back to "any bell is on".

## Embedded web views

`ui/screens/EmbeddedWebScreen.kt` is the reusable WebView host: it enables
JavaScript + DOM storage, shows a native loading spinner and an error
state, and lets the system back gesture walk the WebView history first.

The error state (`WebPageError.kt`) covers the WebView, whose own error page is not
seen, and has a **Retry** button. Without an answer it says "Can't reach <host>" and
loads the page again by itself, when the phone gets a network it did not have when
the page failed and when the screen is resumed. A main-frame HTTP error, such as a
`5xx` or `404` on the page shell, reads "<host> answered with an error (502)" and
waits for **Retry**. Once the page has [kept the app itself](features/offline.md#the-app-itself), which takes a
server on `https://`, a page opens from the device instead and says so itself, and the error state is not seen. A
client-rendered SPA returns `200` for `/feed`, so token-expiry
`401`s surface on client-side `fetch`, not the main-frame load.

The WebView follows the **system dark-mode** setting even though the native UI
stays light: it is built against a day/night-themed context
(`Theme.Aurboda.WebView`) with algorithmic darkening allowed, so the embedded web
app's `prefers-color-scheme` resolves to dark when the system is dark and its own
dark CSS applies (the page declares `color-scheme: light dark`).

What the pages keep on the device for that belongs to an account. A sign-out in the app, and another account signing in,
deletes it (`WebKept.kt`): in a WebView without a window, with a page on the server's origin that deletes the
database. The rest of the site's storage stays, such as drafts that must outlive a sign-out.

### JS dialogs and file inputs

A WebView without a `WebChromeClient` suppresses every JavaScript dialog —
`confirm()` returns `false`, `prompt()` returns `null`, `alert()` shows nothing —
and every `<input type="file">`. `EmbeddedWebScreen` installs one
(`ui/screens/EmbeddedWebChrome.kt`) that shows `alert`/`confirm`/`prompt` as
native dialogs (back or an outside tap counts as Cancel) and backs file inputs,
including `multiple`, with the system picker. Embedded pages can therefore keep
using the browser's own dialogs and file inputs.

### Leaving a page that asks first

Native navigation destroys the WebView without a `beforeunload`, so a page that
must not be left by accident says so through `window.aurbodaLeaveGuard`: while it
is a function returning a non-empty message, the app asks before leaving, with that
message and **Leave** / **Stay** (`AurbodaApp` in `MainActivity.kt`; the reading and
decoding are in `ui/screens/WebLeaveGuard.kt`). A bottom-bar tab tap, back from an
embedded page to the More hub, a tab opened from the More hub, a web page opened
from the Add tab, and the back gesture walking the WebView history all ask; a deep
link (widget, notification) and logout do not. Only a page on the signed-in
server's origin is asked. The live strength session uses it, so a tab tap does not
lose an unsaved session, and so does the **Settings & fields** tab of an activity type
with unsaved changes.

### Keeping the screen on

The WebView is not known to support the Screen Wake Lock API, so a page that must
keep the screen on asks the app through `window.AurbodaKeepAwake.set(true)` and lets
it sleep again with `set(false)` (`ui/screens/WebKeepAwake.kt`). The app sets
`keepScreenOn` on the WebView, which only applies while the WebView is on screen:
leaving the screen or putting the app in the background lets the screen sleep,
and every full page load starts with it off. Like the auth bridge, it is installed
only for a page on the signed-in server's origin. The live strength session uses it
while it is open (`apps/web/src/utils/keepAwake.ts`, which falls back to
`navigator.wakeLock` in a browser).

### Following a change of the menu

A page that saved the menu settings (the pages hidden or pinned, the places on the bottom bar) calls
`window.AurbodaMenu.changed()` (`ui/screens/WebMenuChanged.kt`; `tellAppMenuChanged` in `apps/web/src/embed.ts`), once
the last of the saves under way is through. The app then reads the settings again, so its bar follows a choice in Settings → Menu without the
page being left. The call carries nothing: all it can do is make the app read the settings once more. Like the keep-awake bridge, it is installed
only for a page on the signed-in server's origin.

### Timer sounds

A [timer with sounds](features/activity-timers.md#timers-with-sounds) started on an embedded page (the
dashboard's Activity timers card, an activity type's page) plays through the app's own player, so it
rings with the screen off. The page finds `window.AurbodaTimer` (`ui/screens/WebTimerSounds.kt`, added
like the keep-awake bridge only for a page on the signed-in server's origin) and its runner hands the
whole run over instead of scheduling Web Audio (`withNativeTimerSounds` in
`apps/web/src/components/TimerPlayer/timerAudio.ts`):

- `play(json)` with `{run_id, timer, count_in_from_ms, start_sound_at_ms, activity_type}` starts
  `TimerSoundService` for the run (replacing any other) and answers `"ok"`; any other answer, or no
  bridge, and the page plays the sounds itself.
- `attach(run_id, activity_id)` once the start has reached the server: for a timer that stops at its
  length, the player then sends `POST /activities/{id}/stop` with `end_time` = start + length itself, in
  case the page is gone by then (the page sends the same stop; the server takes both).
- `cancel(run_id)` on a stop, a discard, a cancel in the count-in, or when the activity was stopped
  elsewhere.

The page still makes the start and stop requests. It does not keep the screen on while the app plays,
and it drops the "Keep this page open" hint. The player's notification has **Stop sounds**, which
silences it and leaves the activity to the page.

### Camera and microphone (barcode scanning, voice notes)

The food pages can read a product barcode with the camera (see
[openfoodfacts.md → Scanning](openfoodfacts.md#scanning)), which in the WebView
needs both the app's `CAMERA` permission and a `WebChromeClient` that answers the
page's `getUserMedia` request. The manifest declares `android.permission.CAMERA`
with `android.hardware.camera` marked `required="false"`, so the app still installs
on devices without a camera. The permission is not asked for at install or start:
the first time a page opens the scanner, the system dialog asks for it, and a
refusal shows the page's "camera is blocked" message.

The journal editor (**More → Journal**, see [Journal](features/journal.md)) records
voice notes with the microphone the same way: the manifest declares
`android.permission.RECORD_AUDIO` and `MODIFY_AUDIO_SETTINGS`, and `RECORD_AUDIO` is
asked for the first time a page starts a recording; a refusal shows the editor's
refusal message ("The microphone is not allowed for Aurboda…"). Pictures need nothing extra: the file input
already offers the system picker and the camera.

`EmbeddedWebChrome.kt` (`rememberWebCameraPermission`) grants only
`RESOURCE_VIDEO_CAPTURE` (with `CAMERA`) and `RESOURCE_AUDIO_CAPTURE` (with
`RECORD_AUDIO`) — never anything else a page asks for — and only those whose app
permission is held, asking for the missing ones together (`captureResources`). It
answers only a request whose origin has the scheme, host and port of the signed-in
server (`isSameOrigin`) and is `https://` or on the phone itself (`isCaptureOrigin`): a browser
offers neither device to a page from an unencrypted server elsewhere, the home network included. A page that is not on that origin (a challenge on another
instance) gets a chrome client that denies every such request. A request still
pending when the screen leaves is denied.

### Page height and `vh` units

`EmbeddedWebScreen` gives the WebView `MATCH_PARENT` layout params. Without them it gets
`WRAP_CONTENT`, for which Chromium forces a zero layout height, so CSS viewport units (`100vh`) and
the `%` height chain resolved to 0 and full-height pages and `vh`-capped dialogs collapsed. With
them `100vh` equals `window.innerHeight` (measured on a phone, #1356), so page CSS can use `vh` in
the app as in a browser.

A page that fills the shell (`height: 100%`, internal scrolling) must not let its content size the
shell: on narrow screens `.app-content` is `height: auto`, so a tall list would inflate it past the
viewport and the page would scroll instead. `contain: size` on the page root prevents that (see the
Places page).

### Soft keyboard

Focusing an input — a native text field or one inside an embedded page — must
not leave it behind the keyboard. Two mechanisms cover the supported API range:

- **API ≤ 34:** `android:windowSoftInputMode="adjustResize"` on `MainActivity`
  lets the system shrink the window.
- **API 35+:** edge-to-edge is enforced and `adjustResize` is ignored, so the app
  consumes the IME inset itself — `AurbodaAppShell` (MainActivity.kt) pads every
  screen by `WindowInsets.ime` (injectable, so tests can supply a fixed inset).

Both paths shrink the WebView rather than sliding it, which is what makes it
scroll the focused element into view, and the page's height chain follows the
smaller WebView. `KeyboardInsetsTest` covers both.

### The embed contract (web ↔ native)

The web app supports an **embed mode** (`apps/web/src/embed.ts`):

- The native app loads pages with `?embed=1`. In embed mode the web app hides its
  own chrome (header, sidebar, footer) because the native app provides
  navigation. The flag is persisted to `sessionStorage` so it survives
  client-side navigation that drops the query string.
- **Auth is shared, not re-entered.** The WebView exposes a JavaScript bridge,
  `window.AurbodaNative.getAuth()`, returning `{ user, token, is_admin }` JSON (`is_admin` only
  once the app knows it, from `GET /user/settings/menu`). The web app
  reads it at startup (`readNativeAuth`) and seeds its bearer-token auth from it. In embed mode
  the web app keeps auth in memory only: the bridge or nothing, never read from or written to
  `localStorage`, so a stale token left in the WebView's storage cannot sign a logged-out page in,
  and a crafted `?embed=1` link in a browser cannot overwrite the browser's stored session. When the payload changes
  in a page that is already open (a renewed token, or `is_admin` learnt after the page loaded), the app
  updates the bridge and dispatches a window event, `aurboda-native-auth`, only while the page shown is on
  the server's own origin (the refresh carries the token); the web
  app reads the bridge again and applies it as at startup, without a reload. A page signed in to
  another account than the app (by a recovery link) keeps its own. This
  works because both the web app (localStorage) and the Android app
  (EncryptedSharedPreferences) authenticate with the same stateless bearer token. The app renews it
  ([below](#the-apps-session)) and passes the new one on the same way; an embedded page never does.
  The bridge is installed as a **document-start script scoped to the trusted
  origin** (`WebViewCompat.addDocumentStartJavaScript` with `allowedOriginRules`),
  so the token reaches only that origin's frames — a cross-origin iframe never
  receives it. Older WebViews without document-start-script support fall back to
  `addJavascriptInterface`; that is safe because the feed sanitiser strips
  `<iframe>`/`<script>` and external navigation opens in the browser. Keep that
  invariant: never allow-list `<iframe>` into the feed sanitiser. Either way the
  bridge is installed only when the loaded page is on the signed-in server's
  origin (`EmbeddedWebScreen`); a page from another instance (a remote challenge)
  gets no `window.AurbodaNative` at all. A page shown logged out (`EmbeddedWebScreen` with no
  username or token, the signup page) gets no auth bridge either.
- **Storage is shared too.** Every account that has used the app with a server shares the WebView's
  `localStorage` for it, so what the web app keeps there for an account is kept apart from the others':
  unsaved drafts and last choices through `apps/web/src/state/account-storage.ts`, loaded dashboards with
  the account in their key.
- **Tokens come back through one channel.** A page that gets a new session token hands it to the
  app with `window.AurbodaAuthHandback.postMessage('{"token":"…"}')` (`handBackAuthToNative`):
  after a password change or **Sign out everywhere** on the Settings page, after signing up, and after
  a password in the "Confirm it's you" prompt. The object is installed with
  `WebViewCompat.addWebMessageListener` for the server's origin only, and the app takes a message
  only from the main frame of that origin (`handbackToken`, `ui/screens/WebAuthHandback.kt`). It
  then checks the token with `GET /api/auth/session` before storing it: signed in, only a token for
  the same account is kept, so a page cannot switch the app into another account, and it is checked
  again when the app's own token was renewed meanwhile (`takeHandedBackToken`); logged out (the
  signup), the account the server names is signed in. There is no `addJavascriptInterface`
  fallback: that API is reachable from every frame of every origin and cannot tell which one
  called. A WebView without `WEB_MESSAGE_LISTENER` gets no hand-back: the Settings page then says
  the app will ask to sign in again and does not show **Sign out everywhere**, the login screen
  offers no **Create an account**, and a session from the prompt is only used by the page that asked.
- **Provider sign-ins go through a second object.** A page asks the app to run a provider sign-in
  in a browser tab with `window.AurbodaOidc.postMessage(…)` (`startNativeOidc` in `embed.ts`):
  `{"action":"link","provider_id":"…"}` from the Settings page, or
  `{"action":"signup","provider_id":"…","invitation":"…"}` from the signup page; either may carry
  `"login_hint":"…"`, the email the user typed to find the provider, which the app passes on to the
  start. It is installed like `AurbodaAuthHandback` (`addWebMessageListener`, the server's origin,
  main frame only, no `addJavascriptInterface` fallback; `nativeOidcRequest` in
  `ui/screens/WebNativeOidc.kt` also checks the provider id, the invitation's length and that a
  login hint is no longer than an email). Each screen provides only the action it
  honours through `LocalNativeOidc`: the signed-in tabs a `link`, the logged-out signup screen a
  `signup`. Without the object (an older app, or a WebView without `WEB_MESSAGE_LISTENER`) the
  Settings page keeps its "open Aurboda in a browser" text and the signup page shows no provider
  buttons. A Settings page signed in to another account than the app's asks for no link either.
- **Passkeys are created through a third object.** The WebView has no WebAuthn, so a page asks the
  app to create a passkey with `window.AurbodaPasskey.postMessage(…)` (`createPasskeyNatively` in
  `embed.ts`, used by `createPasskey` in `utils/passkeyCreate.ts`): **Sign up with passkey** on the
  signup page and **Add a passkey** on the Settings page. The page keeps the HTTP: it fetches the
  creation options from its server (`/webauthn/signup/options` or `/webauthn/register/options`),
  sends `{"id":"…","options_json":"…"}` (an id of 1 to 64 of `[A-Za-z0-9_-]`, the options as the
  server sent them, at most 16 384 characters and a JSON object), and posts the answer to the
  verify endpoint itself. The app answers through the same object's `message` event with
  `{"id":"…","response_json":"…"}` or
  `{"id":"…","error":{"code":"…","message":"…","help_url":"…"}}`, the code one of `cancelled`,
  `unsupported`, `other_site`, `busy` (one ceremony at a time per page) or `failed`. Before any
  prompt the app checks that the options' `rp.id` is the server's host or a parent domain of it
  (`createPasskeyForServer`, `PasskeyCreation.kt`) and refuses another site's as `other_site`; the
  origin in the answer is Credential Manager's (the app's `android:apk-key-hash:…`), never one the
  page chose. It is installed like the other two (`installNativePasskey`,
  `ui/screens/WebNativePasskey.kt`); the signup screen and the signed-in tabs both provide it
  through `LocalNativePasskey`, each for its own server. Signing in with a passkey stays native (the
  login screen). Without the object (an older app) the signup page offers no passkey, and the
  Settings page disables **Add a passkey** and says to update the app or use a browser.
- **Confirming it's you goes through a fourth object.** The "Confirm it's you" prompt can take a
  password itself. For the other ways it asks the app to sign the user in again, with
  `window.AurbodaConfirm.postMessage(…)` (`confirmNatively` in `embed.ts`):
  `{"id":"…","method":"passkey"}` or `{"id":"…","method":"provider","provider_id":"…"}`, the second
  with an optional `"login_hint":"…"`. The app runs the passkey login or the provider sign-in of its
  login screen (`confirmNatively`, `NativeConfirm.kt`). It keeps the new session only when it is for
  the account and the server that were signed in when the page asked, and still are, after the same
  check as for a token a page hands back. Only then it answers, through the object's `message`
  event, with `{"id":"…","token":"…","username":"…"}`, the account the session is for: a page can be
  signed in to another one than the app, after a recovery link for example, and the prompt then
  takes only the password. Otherwise the answer is `{"id":"…","error":{"code":"…","message":"…"}}`,
  the code one of `cancelled`, `other_account` (with the `"username"` that was signed in to),
  `not_linked`, `unsupported`, `no_answer` (from the server), `replaced` or `failed`. The latest
  request wins: the app does not hear of a browser tab that was closed, so pressing a button again
  starts over, and the request before it is answered `replaced`. The prompt goes on only with the
  answer to the request it sent last, or with its own password: a session that comes to the page in
  another way (`aurboda-native-auth`) answers no open prompt. The object is installed like the other
  three (`installNativeConfirm`, `ui/screens/WebNativeConfirm.kt`), and only the signed-in tabs
  provide it, through `LocalNativeConfirm`. Without it (an older app) the prompt offers only the
  password, and says what else to do when the account has none.

### External links

Links inside an embedded page that point **outside the server's origin** open in
the external browser (via `ACTION_VIEW`); same-origin links stay in the WebView. The
origin is the scheme, host and port, so a link to the server's own host over `http://`
or on another port opens in the browser too, and so does a redirect there. The one exception is a
server stored as `http://host` that redirects to `https://host` on the default ports: that stays in
the WebView.
The decision is a pure, unit-tested helper: `ui/screens/WebLink.kt`
(`isExternalLink`). Non-http(s) schemes (`mailto:`, `tel:`, …) are treated as
external.

## Generated API models

The native screens read the API through the Kotlin models `pnpm generate` writes from the
`@aurboda/api-spec` OpenAPI document (`net.aurboda.api.models`, under
`packages/api-spec/generated/kotlin`). Two parts of that document are not usable natively, and the
app embeds the web pages for both; two more rules apply to what it does read:

- **The feed is not in the Kotlin models.** The OpenAPI document (`generated/openapi.yaml`)
  describes `/feed/*` and `GET /people/{id}/posts` in full, but the Kotlin generator cannot express
  their structured payload, so it reads `generated/openapi.kotlin.yaml` instead: the same document
  without those paths and without every schema only they reach. The skipped paths are one list,
  `kotlinSkippedPaths` in `packages/api-spec/src/openapi-kotlin-filter.ts`. The Feed tab embeds the
  web feed; the old post notifier's `/feed/timeline` and `/feed/following` reads parse raw JSON.
- **Some correlation models compile but do not decode.** The generator flattens a discriminated
  union into one class with every variant's fields, so kotlinx cannot decode
  `CorrelationSelector` (and `CorrelationSelectorOutput`), the generic correlation's lag-result
  union (`GenericCorrelationDataPostTriggerValue`, the values of `post_trigger`) or the other
  union-valued classes (`GenericCorrelationBodyOutcome`, `GenericCorrelationDataOutcome`,
  `GenericCorrelationDataBaseline`). The app embeds the correlation pages and reads none of them;
  they need hand-written serializers before it ever reads correlations natively.
- **A defaulted field that is not a plain boolean, number or string is optional in Kotlin.** The
  server always sends a field with a default, but the generator only writes the default into
  Kotlin for a plain boolean, number or string (and an inline enum). For the rest (a list, a map,
  a referenced enum or object, a nullable) `openapi-kotlin-filter.ts` takes the field out of
  `required`, so it reads `T? = null` and a server from before the field still decodes. Read such a
  field with a fallback (`hiddenPages ?: emptyList()`).
- **`GoalOutput` does not decode.** It is a union the generator writes as a sealed class whose
  discriminator kotlinx does not find, so the app never decodes `UserSettingsResponse` (whose
  `goals` is one); the menus read the small `MenuSettingsResponse` instead.

## Login screen

The login screen (`ui/screens/LoginScreen.kt`) is native, since it works logged out. It has the
web login page's two steps ([identifier-first sign-in](sso.md#identifier-first-sign-in)). The first:
the server URL, **Sign in with passkey** (Credential Manager), one button per
[sign-in provider](sso.md#in-the-android-app) the server offers, the **Username or email** field
and **Continue**, which asks `AuthApi.loginNext` (`POST /auth/login/next`). `loginContinue` in
`LoginSteps.kt`, a pure function with its own tests, turns the answer into the next step: the
password step ("Signing in as …" with **Change**, the password, **Login** and a button per linked
provider), a provider started at once with the typed email as its hint, a choice of providers, the
no-provider sentence under the field, or, on a server with
[password sign-in turned off](sso.md#password-sign-in), the no-password sentence
(`LoginNextResult.NoPassword`, `NO_PASSWORD_MESSAGE`). A server without the route (404) answers the password
step, so an older server works as before. Changing the server URL goes back to the first step. Both
autofill nodes (username and password) stay registered, so a password manager fills and saves the
pair across the two steps. The providers load with the email check, half a second after the server URL stops changing
(`AuthApi.oidcProviders`; an older server without them shows none). A list or an email check that
failed to load (offline, or the server failing) is tried again on each `ON_RESUME` and each time a
network becomes available, so coming back to the app or online brings the buttons and the recovery
link.

### Server URL and unencrypted servers

The **Server URL** field on the login screen and on **More → Account & server** takes an address that
`checkServerUrl` (`ServerUrl.kt`, a pure function with its own tests) allows. An address typed without
a scheme gets `https://`, and trailing slashes are dropped.

- `https://` to any host is allowed.
- `http://` is allowed only to a host that is local by its name or address, never by a DNS lookup:
  `localhost`, a name without a dot (`nas`), a name ending in `.localhost`, `.local`, `.lan`,
  `.internal` or `.home.arpa`, and the private, link-local and shared ranges (`10.0.0.0/8`,
  `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `100.64.0.0/10`, `127.0.0.0/8`, `::1`,
  `fc00::/7`, `fe80::/10`). Unless it is the phone itself, the field then says "Not encrypted: others
  on this network can read your password and data. Use only on a network you trust."
- `http://` to any other host is refused: the buttons are disabled, the server is not asked for its
  providers, and the field says "This address is not encrypted. Use https://, or an address on your
  own network."

The rule applies where an address is entered. An install already signed in to an `http://` server
that would now be refused stays signed in, and its sync, widgets and embedded pages go on; signing in
again needs an allowed address. If such a server redirects `http://` to `https://`, its embedded
pages load without the app's sign-in (see [External links](#external-links)) until the Server URL is
changed to the `https://` address.

The manifest still permits cleartext traffic (`usesCleartextTraffic`), because servers on a home
network and [ActivityWatch](activitywatch.md) on `http://localhost:5600` need it and a network security
config cannot list address ranges. So the app holds the rule, not the platform.

### Answers and provider sign-in

A login the server refuses shows the server's own `error` (`AuthApi.login` reads it from any non-2xx
answer), such as the sentence a server with passwords off gives an account that has another way in.
A password login on such a server that answers `add_login_method: true` (a password-only account)
signs in as usual and then opens the embedded Settings page at `ADD_LOGIN_METHOD_PATH`
(`/settings?add_login_method=1#passkeys`) in the More tab, where the page says to add a passkey or
link a sign-in provider.

A provider button starts an app sign-in (`AuthApi.oidcStart`, `{"client": "app"}`), keeps the
verifier in memory (`OidcLogin.pending`, `OidcLogin.kt`, for ten minutes) and opens the provider in a
Custom Tab (`androidx.browser`), falling back to `ACTION_VIEW`. The server sends the browser back to
`net.aurboda.oidc://callback?code=…` (or `?error=…`), which `MainActivity` claims with an intent
filter. `MainActivity` hands the callback to `OidcLogin.callback` and clears the intent's data so a
recreated activity does not replay it; when the browser started a second `MainActivity` on top of its
tab, that copy brings the running one forward (`CLEAR_TOP | SINGLE_TOP`) and finishes. The login screen
trades the code with the verifier (`AuthApi.oidcExchange`) and saves the session like a password login.

A `?signup_code=…` (an unlinked identity on a provider that allows signup, when the server's signup
mode lets it in) replaces the form with a native username step (`ui/screens/OidcSignupStep.kt`):
what `GET /auth/oidc/signup-info` says, a username prefilled from the email, an optional display
name, and **Create account**, which posts them with the code and the verifier
(`AuthApi.oidcSignup`) and signs in. **Cancel** goes back to the form.

A link starts from the embedded Settings page (`AurbodaOidc`, see
[the embed contract](#the-embed-contract-web--native)): the app starts it with its own token
(`AuthApi.oidcLinkStart`, with the page's `login_hint` when it sent one), keeps the verifier with
the flow marked as a link, and opens the provider. Every start refuses an authorization URL that is
not http(s) (`isHttpUrl` in `AuthApi.kt`, and `openInBrowserTab` again) as a failed start: the
provider's discovery document is not trusted with what the browser opens. The `?link_code=…` that comes back reaches the signed-in app (`OidcLogin.linkCallback`),
which completes it (`AuthApi.oidcLinkComplete`) and opens
`/settings?oidc=linked#sign-in-providers` (or `?oidc_error=<code>`) in the More tab.
`OidcLogin.deliver` routes each callback by whether the app is signed in and what the pending flow
is for (`routeOidcCallback`): anything with nowhere to go is dropped, so a later screen shows no
stale error, together with the pending flow unless that is a link in progress (`dropsPendingFlow`): a
stray login answer while signed in does not cancel a link.

A sign-in for the "Confirm it's you" prompt (`AurbodaConfirm`, see
[the embed contract](#the-embed-contract-web--native)) starts like one from the login screen, with
`"confirm": true`, and its flow is marked as a confirmation. What comes back is kept together with the flow it
answers (`OidcLogin.confirmCallback`), and only the request that started that flow reads it
(`awaitConfirm`). The request ends when another sign-in or link takes the flow's place, after ten
minutes, or when the app is signed out. A callback does not say which sign-in it came from, so while a
confirmation is pending it takes any login code, signup code or failure as its answer, for example from
a browser tab that an earlier press opened. The server refuses such a code, since it does not belong to
the verifier, and the prompt shows the error; pressing the button again starts over. A link code is not
taken as its answer, but the app opens the Settings page for it, with an error, and that ends the prompt.

**Create an account** shows when `/status` says signup is `open` or `invite_only` (and the WebView
can hand a token back, see [the embed contract](#the-embed-contract-web--native)). It opens the web
`/signup` page embedded and logged out (`ui/screens/SignupScreen.kt`), with a native **Back to sign
in**. In the app the page offers password signup, with the **Invitation link** field on an
invite-only server, and the provider buttons, which the app runs itself (with the page's invitation)
before going back to the login screen for the username step. **Sign up with passkey** is first, as in
a browser: the app creates the passkey with Credential Manager (`AurbodaPasskey`, see
[the embed contract](#the-embed-contract-web--native) and
[passkeys in the app](passkeys.md#creating-passkeys-in-the-android-app)). After a password or
passkey signup the page hands the new token back, the app checks it and signs in.

## The app's session

A renewed session token is refused 30 days after it was issued
([account-recovery.md](account-recovery.md#how-long-a-session-lasts)), so the app swaps the one it
holds once it is a day old (`POST /api/auth/session/renew`, `SessionRenewal.kt`): when the main screen
resumes, which is also when a new sign-in's token is swapped the first time, and once a day in
`SessionRenewalWorker` (WorkManager, unique, needs a network). The worker is its own rather than a step
of the background sync, since that can be off while widgets, notifications and the phone sensors still
use the token. A renewal that fails (offline, or a server too old to have the route) keeps the token and
is tried again the next time. The new token is stored with its time through `CredentialsManager`, only
while the stored one is still the one that was swapped, so it does not undo a sign-out, another sign-in
or a token a page handed back. Requests under way with the old token are answered as before.

## Refused tokens and read-only accounts

- **401: logged out.** The HTTP clients that carry the stored token (background
  sync, the Sync tab, the app shell, the notification poll, the widgets, the phone
  sensors) install `tokenRefusalPlugin` (`SessionRefusal.kt`): a `401` to a
  request whose bearer token is the stored one clears the credentials and flags
  the session as refused. That is what happens after the account's password is
  changed or reset elsewhere, or after **Sign out everywhere** ([account-recovery.md](account-recovery.md#existing-sessions)).
  The app then shows the login screen with "You were signed out, for example
  because the account's password was changed or reset. Please log in again." — at
  once when it is open, otherwise on the next open. When background work (sync,
  the notification poll, a widget, the phone sensors) is the one refused, a
  "Signed out of Aurboda" notification says so, in its own **Sign-in** channel,
  and goes away at the next sign-in. The account's other notifications leave the shade
  ([Signing out](#notifications)). The embedded pages never tell
  the app about a `401` (they get the token through the auth bridge), so the app
  checks the stored token itself whenever the main screen resumes: the menu settings
  read (`GET /api/user/settings/menu`) is that check. Background sync that hits a `401` stops without a retry.
  Changing the password, or **Sign out everywhere**, on the embedded Settings page keeps the app signed
  in: the page hands the new token back ([the embed contract](#the-embed-contract-web--native)) and the app stores it. A
  request the app made with the old token in the moment between (one round trip of the
  `GET /api/auth/session` check) can still sign it out.
- **402: read-only.** A read-only account (plan or trial expired) is answered
  `402` with `{ error, payment_url }` on every write. Sync stops that run without
  a retry or backoff, keeps the queued data (the Add Data queue, the Health Connect
  changes token, unacknowledged write-backs) for when the plan is renewed, and
  shows the server's `error` as the background sync status and in the sync
  progress view. It does not log out; the periodic run tries again on its normal
  schedule. `classifyHttpStatus` (`HttpOutcome.kt`) is where the status codes get
  their meaning.
- **Refused entry.** A write the server refuses shows the server's `error` (e.g.
  `"strength_score" is calculated by Aurboda and cannot be written.`), on the Add
  form as on the web, rather than only the status; a body without one shows
  "Server returned" and the status. A queued entry (or its comment) refused with
  `400`, `404`, `409`, `413` or `422` (`isPermanentRefusal`) is marked refused: it
  stays in the pending list as "Refused:" and the reason, "Not sent again. Edit or
  delete it.", and sync no longer sends it until its time is edited; **Retry**
  sends it once more and it stays refused if it is refused again, or if the
  attempt gets no answer at all (offline), in which case the reason is kept too.
  Its sync stage then reads "1 entry needs attention" when nothing else is
  queued. Other failures (offline, timeouts, `5xx`) keep being
  retried, counted as "Failed Nx". A queued activity with a comment whose answer
  names no created activity is refused the same way, with its own reason and a
  `422`, since sending it again would add the activity twice.

## Backups

The app leaves its sign-in store (`AurbodaSecurePrefs`) and the local ActivityWatch key out of Android's
cloud backup and device transfer: both are encrypted with a key that never leaves the device, so a copy
could not be read elsewhere. A restored or transferred install asks to sign in again; Add entries and sensor readings
that moved with it wait there for their account. The stores with data
still queued for upload (`PendingDataStore`, the phone sensors' `PhoneSensors` and the timer widgets'
`activity_timers`) are left out of cloud backup but move with a direct device transfer on Android 12 and
newer. The last two hold their settings as well, so after a cloud restore the phone sensors are off until
turned on again. The rules are `res/xml/data_extraction_rules.xml`, and `res/xml/backup_rules.xml` for Android
11 and older, whose one rule set covers both kinds, so there the queued data does not move either.

## Live sensors

The native **Live** screen (`ui/screens/LiveScreen.kt`) connects to Bluetooth LE sensors that
speak the standard profiles: heart-rate monitors (Heart Rate service `0x180D`, e.g. a Polar H10)
and running speed and cadence pods (RSC service `0x1814`, e.g. a Zwift Runpod). It scans for them
and lists what it finds; each connected sensor gets a card with its live heart rate, or cadence
and steps, the sync state (with **Enable HC** while Health Connect writes are not permitted), an
**Auto-reconnect** switch and **Disconnect**. A heart-rate card also shows HRV (RMSSD over the
RR intervals, with a five-minute chart) once enough intervals are in. The **Phone Step Counter**
card counts steps from the phone's own step sensor instead.

While a sensor is connected and the Live screen is the one showing, the phone's screen stays on, so
a heart rate can be watched through a whole session. A sensor that drops out keeps it on for two
more minutes while the app waits for it to come back; **Stop**, and a last **Disconnect** unless
the phone step counter is counting, let it go at once. With no sensor connected, on another screen
or with the app in the background, the screen sleeps as usual.

Treadmills that speak the Fitness Machine profile (FTMS service `0x1826`, Treadmill Data
characteristic `0x2ACD`, e.g. a Star Trac OpenHub console once its Bluetooth button is pressed)
connect the same way; a device that offers FTMS as well as heart rate or RSC is taken as a
treadmill. A fitness machine whose FTMS advertisement names another machine type (indoor bike,
rower, cross trainer, step or stair climber) is not listed as a treadmill: only its heart rate or
RSC service is offered, if it has one. A treadmill's card shows the belt speed in km/h and the
pace in min/km, with the distance, incline and elapsed time the console reports. Every moving
sample is stored, plus the first zero after one to mark the stop, while the zeros of a standing
belt are dropped. Each goes to `POST /metrics/bulk` with `source: "ftms"` as two metrics at the
same time: `speed` (m/s) and `elevation`, the climb in metres since the treadmill connected (from
0, rising with the incline: the console's own elevation gain when it reports one and fills it in,
else the distance, or the speed over time, times the incline). An auto-reconnect to the same
treadmill carries the climb on rather than starting it from 0 again; **Disconnect**, **Stop All
Sensors** or another treadmill start it afresh. A treadmill activity in the same time window so
shows the average speed, the pace, the climb as its elevation gain and, when the activity has no
distance of its own, the distance integrated from the speed samples. Distance and incline
themselves are not stored, and the console's own heart rate is not used.

The treadmill card's **Log activity automatically** switch logs an activity from the belt speed
(`ble/TreadmillAutoLog.kt`). It is one setting for every treadmill, kept on the device and on by
default. A session starts at the first moving reading and ends when the belt has stood still, or the
treadmill has been out of reach, for more than 5 minutes, or at once when the treadmill disconnects
without auto-reconnect or the sensors stop. The activity ends where the movement ended, not when the
pause ran out, and a drop that auto-reconnect recovers within 5 minutes keeps one activity. It is
`running_treadmill` when the belt ran at 6.5 km/h or faster for at least a fifth of the moving time,
else `walking`, with the `distance` in metres integrated from the speed; under a minute of movement
logs nothing. The activity is created with `POST /activities` when the session ends, through the
pending entries queue: one that could not be sent is listed under the Add tab's pending entries and
retried by the next sync. Each connected treadmill has a session of its own, so two belts moving at
once log two activities that overlap in time. A session is tracked whatever the switch says and the
switch is read when it ends, so turning it on mid-run logs from the belt's start. The open sessions
are stored every five seconds, so they survive the system killing the service.

The Live screen, also with Bluetooth off, keeps a note for a day for each session of a minute or more
of movement that was not logged because the switch was off, until **Log it** logs it through the same
queue or **Dismiss** removes the note. A logged session is confirmed by a note too, which the next
session's end, **Dismiss** or a day removes. A note names the account its session belongs to and is
shown to, and logged for, that one only. One an older version left goes to the account signed in, or
that last was.

The connections run in a foreground service (`ble/SensorService.kt`), so they go on with the
screen closed; **Stop All Sensors**, or the notification's stop action, ends it. Every five
seconds the service sends the new samples to the backend as Health Connect records
(`POST /sync/HeartRateRecord`, `/sync/StepsRecord`, and `/sync/HeartRateVariabilityRmssdRecord`
when the RR window is reliable), and a treadmill's readings as above. When the sensors stop, the
heart-rate and treadmill samples not yet sent get one last upload, given 10 seconds, so the
treadmill's closing zero is kept; what that does not send is dropped. What the backend took is
gathered for Health Connect and written where permitted once a minute, in one call (`ble/LiveHealthConnectWrites.kt`): one heart-rate
record and one HRV record (the minute's latest reading) per clock minute, plus the step minutes,
and once more when the service stops. A write Health Connect refuses for its rate limit is kept
and tried again at the next minute, up to 6 hours of it; a backlog is written an hour per call.
Treadmill readings go to the backend only: writing the speed to Health Connect would need the
`WRITE_SPEED` permission, which has to be declared in the Play Console first, so its card has no
**Enable HC**.

**Whose a sample is.** One run of the service belongs to one account, the one signed in when it started, or
that last was, and sends only while the app is signed in to it. When another account signs in, the service ends
as at a stop, except that what it has not sent is not sent any more, and starts anew with the same sensors
(`SensorService.restart`). So the samples not yet sent, the beats an HRV is computed from, the charts, the step
counts and the account's open treadmill session never go over to the next one. A sign-out alone, or the same account signing in
again, leaves the service running; while signed out nothing goes to the backend and nothing is kept for later, but heart
rate, HRV and steps still go to Health Connect. A stored treadmill session of another account, left by a process the
system killed, ends when the service starts. The sensors, their auto-reconnect and **Log activity
automatically** are the phone's, whoever is signed in.

A sensor with auto-reconnect on is reconnected with backoff after a drop, and after a reboot or
when Bluetooth comes back on (`ble/BleAutoConnectReceiver.kt`). **Disconnect**, **Stop All
Sensors** and the notification's stop action pause that: the sensor stays disconnected, through
reboots and Bluetooth restarts too, until it is connected again from the Live screen. The switch
keeps its setting throughout.

## Phone sensors

The Sync tab's **Phone sensors** card (`ui/screens/PhoneSensorsCard.kt`) turns on recording of the
phone's own light, pressure, temperature and humidity sensors, and the sound level through the
microphone, as metrics, every 5 to 60 minutes. The
settings and the queue of readings are kept in `SharedPreferences` (`PhoneSensorStore.kt`).
A foreground service of type `health` (`phonesensors/PhoneSensorService.kt`), woken by an inexact
`AlarmManager` alarm (`PhoneSensorAlarmReceiver`), takes one reading per sensor
(`PhoneSensorSampler.kt`) and sends the queue to `POST /metrics/bulk` (`PhoneSensorUpload.kt`);
`PhoneSensorBootReceiver` resumes it after a reboot or update. When sound level is on, the service
also asks for the `microphone` type (`PhoneSoundSampler.kt` measures the level), which Android grants
only while the app is visible, so it falls back to `health` alone otherwise and `MainActivity` calls
`PhoneSensorService.ensureRunning` on every resume to win the microphone back (a resume takes no
reading of its own). It is separate from
the BLE `SensorService`. See [phone-sensors.md](phone-sensors.md).

**Whose a reading is.** The settings are the phone's: recording goes on through a sign-out, and when another account
signs in. A reading is the account's that is signed in when it is taken, or that last was
(`CredentialsManager.lastAccount`), and only that one is sent it and shown it on the card. So each account has its own
queue, of up to 5000 readings, and its own latest readings, under `<server>/<user>/queue` and `<server>/<user>/latest` in
the same preferences. What waits for an account goes out with the first reading after it has signed in again; until then
**Account & server** counts it ("Whose an entry is" under [Navigation](#navigation)). What an older version kept, and what
was read before any account was known, is under `queue` and `latest` alone. The next reading gives it to the account
signed in, or that last was, and with neither the next sign-in does.

## Home-screen widgets

Every widget has a dashboard card that shows the same thing on the web (the
Goals card, the [Challenge](features/dashboard.md#challenge) card, the
[Sparkline](features/dashboard.md#sparkline-card) card, the
[Last Night](features/dashboard.md#last-night) card, the
[Activity Timers](features/dashboard.md#activity-timers) card). The reverse does
not hold: a card gets a widget only where a glance or one tap without opening the
app pays, since a widget cannot host a WebView and is a second, native
implementation. A widget and its card share one settings schema in
`packages/api-spec`, so the picker and the card editor offer the same choices.
Planned: one-tap check-ins with their card (#2413).

These `AppWidgetProvider`s live in `widget/`:

- **HR Zones** (`HrZoneWidgetProvider` + `GoalsWidgetService`): the goal
  progress bars from `GET /goals/progress/widget`, one row per goal in the web
  order, with the same colours, overflow bar and green "★ 0" for a max goal
  kept at 0 as the web Goals page (see
  [Goals: Android Widget](features/goals.md#android-widget)). It is resizable and
  its rows scroll. Tapping it opens the Goals page. A row's middle hint shows the
  goal's streak (`streak_days` / `streak_state` / `streak_needed_today` on the
  widget response, worded by the pure `goalHint` in `GoalsWidgetModel.kt`) in
  place of, or before, the "tomorrow" amount, on one line.
- **Challenge** (`ChallengeWidgetProvider`, min 2×2, resizable): the race chart
  and leaderboard of **one** challenge, hosted or joined. When the widget is
  placed the launcher opens `ChallengeWidgetConfigActivity` (a Compose list of
  the user's hosted + active joined challenges, from `GET /challenges` and
  `GET /challenges/participations/mine`); the pick is stored per widget id in
  SharedPreferences (`ChallengeWidgetPrefs.kt`). Rendering — including the
  network fetch — runs in `ChallengeWidgetWorker` (WorkManager, unique
  `APPEND_OR_REPLACE`), enqueued by the provider's `onUpdate`/resize, the config
  screen, and after every sync; the receiver itself never blocks. The worker
  fetches the user's hosted + joined lists **once** per refresh and shares them
  with every widget (`fetchChallengeWidgetLists`, #991); the challenge itself
  (name, unit, window — so a rename or a left challenge shows) comes from those
  lists, the standings from the **hosting** instance's public
  `GET /public/:username/:slug/standings` (discovered via `/.well-known/aurboda`
  like a federated join, `ChallengeApi.kt`). A cancelled worker propagates its
  `CancellationException` out of the API helpers instead of turning it into an
  error result. The chart is a Canvas bitmap
  (`ChallengeChart.kt`) — a widget can't host a WebView — with the same member
  palette as the web page; bucket ends come from the host's
  `effective_bucket_size` on the standings response (calendar days/weeks/months
  in the challenge zone, `bucketEndAt`), inferred from the data only for a host
  that doesn't send it. The leaderboard rows are added with
  `RemoteViews.addView`, as many as fit for the launcher-reported size
  (`planChallengeWidgetLayout`), always keeping the signed-in user's row; when
  that row was pulled up from below the cut on a widget too narrow for the rank
  column, it alone keeps its rank, prefixed "…" (`rankCellText`, #992), so a
  10th place never reads as 2nd. All
  the pure logic (series, rows, layout, texts) is in `ChallengeWidgetModel.kt`
  and unit-tested. Once the challenge has **ended** the widget shows the final
  standings: a result banner above the chart — a big 🏆 "You won!" when the
  signed-in user won (or tied for the win), 🥈 / 🥉 "You came 2nd/3rd" naming
  the winner when they made the podium, otherwise "<winner> won" with where the
  user finished (`challengeResultBanner`) — and medals in the rank column
  (`rankLabel`; ranks are competition ranks, so equal totals share one). A
  challenge scored by [improvement](features/challenges.md#improvement-in-percent)
  shows each member's change ("+14.2%", `formatPercentChange`, the twin of the
  one in `packages/api-spec`), an
  [assessment challenge](features/challenges.md#assessment-challenges) the points
  gained ("+4.2", `formatSigned`, unit "points"), "—" ranked last for a member without a start
  value, "improvement" instead of a percent unit, and a chart that goes below 0 when a
  line does (`raceRange`). On a
  2×2 cell the chart gives way to the banner + two rows
  (`planChallengeWidgetLayout(showResult = true)` → `showChart = false`). The
  widget flips to final standings as soon as `end_ts` passes, while the host's
  feed announcement waits a grace period (6 h) for late syncs — so for those
  hours the widget's podium is provisional and may differ from what is
  eventually announced.
  Tapping the widget deep-links to `/u/<owner>/<slug>` (or the
  absolute URL for a challenge on another instance) in the More tab.
  **Moving on:** each refresh runs `widgetTarget` over the user's picks — a
  running, upcoming or less-than-a-day-finished challenge is kept; a day after
  the end (or at once when the challenge is gone from the lists) the widget
  advances to the running pick ending soonest, else the soonest upcoming, and
  rewrites its stored config; with nothing open it asks
  `GET /challenges/discover` and renders the first result as a **suggestion**
  ("Join a challenge?" + name, host, window; tap opens the user's own
  `/challenges/join?challenge=<share url>&confirm=1` — `challengeJoinConfirmPath` —
  which shows the challenge and joins it on a Join click (`confirm=1` matters only to
  servers from before the page always waited for the click); the host's page would only
  offer "Join from another instance", the user not being logged in there),
  falling back to the finished challenge's final standings when there is none,
  or to "No open challenges — tap to pick one" (opens the picker) when there
  isn't even that.
  The web counterpart is the dashboard's [Challenge card](features/dashboard.md#challenge),
  which the Home tab shows through the embedded dashboard.
- **Metric** (`MetricWidgetProvider`, 2×2, resizable down to 2×1): one metric's latest
  value with its unit, the change against the previous period, the period
  average and a sparkline (a Canvas bitmap, `Sparkline.kt`; hidden on a
  one-cell-high widget) — the dashboard's
  [Sparkline Card](features/dashboard.md#sparkline-card). When the widget is
  placed the launcher opens `MetricWidgetConfigActivity`, a searchable list of
  the built-in metrics then the user's custom ones (`GET /metrics/custom`, the
  cached list when offline). The built-in list with its labels, the list of
  summed metrics and the metric behind each 7-day, 30-day or weekly view are
  generated from `@aurboda/api-spec` by `pnpm generate`
  (`net.aurboda.api.metrics`, in `generated/kotlin/…/metrics/DashboardMetrics.kt`),
  as the menu is. The pick is stored per widget id as the card's own
  `SparklineCardConfig` (`MetricWidgetPrefs.kt`). `MetricWidgetWorker` reads,
  over the card's window (the start of the day `lookback_days` ago, default 30,
  to the end of today), `GET /period-summary` for the change and the average,
  and the series by the metric's aggregation (`metricAggregation`, as
  `getMetricAggregation`): an averaged metric's bucket averages from
  `GET /metrics/bucketed` in buckets of a fifth of the lookback in hours
  (`6h` for 30 days, `sparklineBucket`), followed by the latest sample, read
  from `GET /metrics/:metric` from the newest bucket's `last_time` on, so the
  value shown is that sample and not an average (the newest bucket's average
  when that request fails); a summed one's
  (steps, calories, zone seconds, a custom metric with `aggregation: sum`)
  daily totals from `GET /metrics/bucketed`
  (`bucket=1d` in the device zone, after the trusted-source dedup), so the value
  shown is today's total, not the last synced interval. The pure logic is in
  `MetricWidgetModel.kt`. A widget
  without a stored metric shows "Tap to pick a metric". Tapping it opens the
  metric's page, `/metric/<metric>`, in the More tab, as a tap on the web card does:
  a view such as `hrv_7day` opens the metric behind it, `/metric/hrv_rmssd`.
- **Last night** (`LastSleepWidgetProvider`, min 3×2, resizable down to 2×1): the
  most recent sleep from `GET /latest-sleep` — score, time asleep (else in bed),
  bedtime – wake-up, the stage strip (`SleepStagesStrip.kt`, the web stage
  colours), minutes per stage and resting HR, HRV and Body Battery against their
  30-day averages, the rows below the headline dropping as the height shrinks
  (`planLastSleepLayout` in `LastSleepWidgetModel.kt`) — the dashboard's
  [Last Night](features/dashboard.md#last-night) card. Its title is
  "Last night": the widget has no settings. `LastSleepWidgetWorker` fetches the night once per
  refresh for every widget. Tapping it opens `/sleep` in the More tab.
- **Activity timer** and **Activity timers**: tap to start a timer for an
  activity, tap again to stop it and save the activity. See
  [Activity timer widgets](#activity-timer-widgets).

Both refresh like the Challenge widget: a WorkManager worker (unique,
`APPEND_OR_REPLACE`) enqueued by the provider's `onUpdate`/resize, hourly
(`updatePeriodMillis`) and after every sync, so a sync that brings a new night
refreshes Last night.

**Whose data a widget shows.** That of the account that is signed in. When the app is signed out (by **Log Out**, by a
change of server or because the server refused its token), and when an account signs in, `CredentialsManager` has Goals,
Challenge, Metric and Last night load again at once (`refreshDataWidgets`). Signed out they show no values: "Sign in to
Aurboda to see …", with the name of the metric or challenge above it, and Goals "No goals to show. Tap to open Aurboda."
Such a refresh does not wait for one under way (`REPLACE`), but for Goals, whose list the launcher loads: there one
under way, which gives up after a minute without an answer, ends first. What a refresh has loaded is drawn, and the
challenge a widget moves on to stored, only through `CredentialsManager.whileSignedInTo`, so one that was under way
for an account leaves nothing on the widgets afterwards.
Which metric or challenge a widget shows is each account's own choice: when another account signs in, the first one's is
put away under its name in the same preferences (`metric_widget`, `challenge_widget`), as the timers are ("Whose a timer
is" under [Activity timer widgets](#activity-timer-widgets)), and a widget the new one has not set up says "Tap to pick a
metric" or "Tap to choose a challenge". After a change of the server's address the same person is another account too:
**Account & server** then offers **Move to this account** (see "Whose an entry is" under [Navigation](#navigation)).

**When a load fails.** Goals, Challenge, Metric and Last night keep what they last loaded (`WidgetKeep.kt`: JSON files in
`noBackupFilesDir/widget_data`, so not in the backups) and show it again when a refresh fails, with the time it was loaded:
"updated 22:10", "updated yesterday 22:10" or "updated 28 Dec" (`WidgetUpdated.kt`). Goals have it in a row above the
first goal, Challenge before the unit, Metric in the place of the average (of the change on a one-cell-high widget) and
Last night after "asleep". It is kept until the next good load, a sign-out, another account's sign-in, or until the widget
is removed (for Goals and Last night the last one of its kind); a Metric or Challenge widget set to something else does
not show it. Some of it is left out when it would no
longer be true: a challenge's result and medals when the standings are from before its end, a night that ended more than
36 hours ago (an earlier night than today's is titled "Night to Wed"), and a goal's streak and "tomorrow" hint from an
earlier day. With nothing kept a widget says that it could not load.
A load that failed because the server could not be reached also enqueues `WidgetRetryWorker` (`WidgetRetry.kt`, unique,
needs a network). That is a load with no answer, with one that is not the server's own, or with status 502, 503 or 504.
The worker asks `GET /status` after 30 seconds, then at doubling intervals for about an hour, and has all four widgets
load again once the server answers. If a load fails all the same right after that, the next retry waits 15 minutes. Another
server that hosts a challenge being away does not count. Any other error waits for the next ordinary refresh.

Widget taps and notification taps reach `MainActivity` as `EXTRA_OPEN_TAB` /
`EXTRA_MORE_PATH` extras (`deepLinkFrom` in `AppState.kt`). On a cold start they
pick the initial tab/page; because the activity is `singleTop`, a tap while the
app is running arrives in `onNewIntent` and navigates the running app to the same
place (`AppState.open`). A link with a More page always opens it in a fresh
WebView, also when More already shows a page (even that same page):
`AppState.open` bumps `AppState.morePageLinks`, and `MoreScreen` keys the
embedded page on the path and that counter, because `EmbeddedWebScreen` loads its
URL only when its WebView is built. `MoreDestination.Web` accepts either a site path or an
absolute URL (`embeddedPageUrl`), so a joined challenge hosted elsewhere opens
embedded too — its own in-page links open in the browser as any external link.
Because the activity is exported, any app can send these extras, so `deepLinkFrom`
keeps a `more_path` only when it is a site path (`/…`, not `//…`) or an http(s)
URL of a challenge the user configured a widget for (`challengeWidgetUrls`);
anything else opens the More hub.

### Activity timer widgets

The web counterpart is the dashboard's [Activity timers card](features/dashboard.md#activity-timers), which the
Home tab shows through the embedded dashboard.

Two providers share one renderer (`ActivityTimerWidgetRenderer.kt`); every decision about what they show is in
the pure, unit-tested `ActivityTimerModel.kt`.

- **Activity timer** (`ActivityTimerWidgetProvider`, 2×1 when placed, resizable from 1×1 to well past 4×1): one
  activity type. At 1×1 it shows the type's icon (its emoji on a circle of its colour) and its name, or the
  running chronometer. At 2×1 it shows the name and "Today 12 min", or a big chronometer, "since 08:27" and a ✕
  that discards the timer. From about four cells wide it adds yesterday's total ("Today 0 min · yesterday 45
  min") and a round play or stop button. Which of the three is drawn follows the launcher's sizes
  (`timerBucket`).
- **Activity timers** (`ActivityTimersWidgetProvider`, 4×1, horizontally resizable down to three cells): 2–4
  types in equal slots. Tapping a type starts its timer, tapping another stops the running one and starts that
  one, and tapping the running one stops it. The running slot is tinted and outlined in its type's colour and
  has its own ✕.

A widget runs at most one timer; several widgets can run at once. A timer stopped under 30 seconds is a
mis-tap: it is discarded, and the widget (and a toast) says "Under 30 s, not saved" until the next tap. While a
timer runs, the widget is outlined and tinted in the type's colour. Once the server has a finished run the widget
shows "Saved · 35 min", "08:27–09:02" and an **Add details ›** pill that opens `/detail/activity/<id>` in the
More tab, until the next start; before that it shows "⟳ sends when online". A run the server refused shows "Not
saved" and the server's reason until the next tap. Neither the widgets nor the notification update once a
second: their chronometers are Android's own.

**Single tap.** With **Log with one tap** the single widget has no timer: each tap logs a point-in-time activity
at once and shows "Logged 14:05" with **Undo ✕** and **Add details ›**. Undo works for 10 minutes; a delayed
`ActivityTimerRenderWorker` then re-renders the widget, which shows "Last 14:05" and, when wide, a round **+**.

**The picker.** Placing either widget, or reconfiguring it, opens `ActivityTimerConfigActivity` (Compose,
`ActivityTimerConfigScreen`). **Your types** lists the cached activity types, refreshed from the server when it
opens and still there offline; **Built-in** lists the [catalogue](features/activity-type-catalog.md) types not in
use yet, "Added to your types on first use". The single widget takes one type, the multi widget 2–4, numbered
in the order they were tapped. Each picked type that has timers with sounds (see **Timers with sounds on the widgets** below)
gets a **Timer · _type_** choice: **No timer** (the default) or one of its timers by its summary ("12 min · gong
every 2 min"), stored per type in the config's `timer_ids` like the web card's; it is hidden, and dropped, with
**Log with one tap**. The switches are **Log with one tap** (single widget only), **Notification while
running** (not with single tap; it asks for `POST_NOTIFICATIONS` and turns itself off when that is refused) and
**Open the activity after stopping** ("after logging" with single tap). Signed out, it only says to sign in
first. A timer still running when its widget is switched to another type keeps showing its own type, and the
next tap stops it.

**Open the activity after stopping.** With that switch on, a tap that stops a timer or logs goes through
`ActivityTimerTapActivity`, a translucent trampoline with no UI. It makes the same change, sends it at once (for
up to five seconds) and opens the activity's page, or, when it could not be sent, the app with "Saved on the
phone; it will be sent when online". A tap on a type with a timer with sounds always goes through it too, since
an activity may start the player's foreground service; any other tap that starts a timer is a broadcast.

**Offline first.** Every tap goes to `ActivityTimerActionReceiver`, which changes the stored state, re-renders at
once and enqueues `ActivityTimerSyncWorker`; it never waits for the network. The sync is a state machine over the
stored records, not a queue of calls (`syncTimers` in `ActivityTimerSync.kt`). A record gets a UUID on the tap,
which the server takes as the activity's `id`, so every request is idempotent and a retry never adds a second
activity:

- running, never sent: `POST /activities/start`, with its `timer_id` when it runs one (a 409 means it was
  discarded elsewhere, and it is dropped); a run still in its count-in is held until its start sound;
- stopped, never sent: one `POST /activities` with its start and end;
- stopped, started on the server: `POST /activities/{id}/stop` (a 404 means it was deleted elsewhere, and it is
  dropped);
- a single-tap log: `POST /activities` without an end;
- discarded: `DELETE /activities/{id}` if a create was ever attempted and not refused (a 404, or any other
  permanent refusal of the delete, counts as done), else just dropped.

`create_attempted` is stored before the first create goes out, so a discard after a lost answer still deletes on
the server, and a stop after a lost start is sent as a stop once the create answers with the running activity.
The id in the server's answer is stored and used for stop, delete and the detail link. A network failure or a
5xx ends the pass and the worker retries with exponential backoff from 30 s. A refused token or a read-only
account (401, 402) ends it without a retry, as the background sync does. Any other refusal marks the record "Not
saved", and the next tap on that widget clears it.

The worker is one-time work that needs a network, enqueued with `REPLACE` so a new tap never waits behind a
backed-off run. It is enqueued on every tap, by the providers' `onUpdate` (every 30 minutes, and after a reboot,
when the render also rebuilds each chronometer and posts the notifications again), after the background sync,
and when the app resumes. It needs no Health Connect permission and does nothing when signed out.

**Reconciling with the server.** After a pass with nothing left to retry, the worker fetches
`GET /activities/running`. A local running timer the server no longer lists, stopped or discarded on the web or
another device, is cleared; only timers the server had started before that fetch can be, so a start that lands
meanwhile stays. An idle timer widget adopts the newest running activity of one of its types that no
local record tracks, so a timer started on the web can be stopped from the widget. Then one
`GET /activities?start=<yesterday 00:00>&end=<now>&types=…` gives each configured type's finished time today and
yesterday, clipped to local days, cached with the date. Both are best-effort: a failure there does not fail the
sync.

**The notification.** With **Notification while running** on, each running timer has an ongoing, silent
notification in the low-importance "Activity timers" channel: "📖 Reading", "Started 08:27", Android's
chronometer, and **Stop and save** and **Discard**, which go to the same receiver. It is removed when the timer is
stopped, discarded or cleared by the server.

**Timers with sounds on the widgets.** A tap on a type with a timer picked starts its count-in: the record's
`start_millis` is the start sound (now + `count_in_s`), `count_in_from_millis` is the tap and `timer_id` the
timer, resolved from the cached types (a timer deleted since is a plain start). The count-in is not logged:
the sync holds the start until `start_millis`, and `ActivityTimerSyncWorker.enqueueAt` (its own unique work, so an
immediate sync does not replace it) runs a sync then. During the count-in the widget says "Get ready" with a
chronometer counting down, and a tap (or ✕, or the notification's **Cancel**) cancels: the record is dropped
and nothing is sent. A tap while running stops it as any timer, the mis-tap rule counting from the start
sound; running, the type's line adds "of 12:00".

The sounds play in `TimerSoundService`, a foreground service of type `mediaPlayback` started from the tap
(`ActivityTimerTapActivity`; if Android refuses the start, the timer still runs and logs, without sounds, and a
warning is logged). It holds a partial wake lock until the last cue plus a minute (at most 4 h), loads the
run's sounds into a `SoundPool` with `USAGE_MEDIA` audio attributes (so ring-silent mode does not mute them;
the media volume does), plays each cue from a `Handler` against `SystemClock.elapsedRealtime`, asks for
transient, ducking audio focus around each sound and vibrates on the first strike of each sound when the timer
says so. The cues are `timerCues` ported to Kotlin (`TimerCues.kt`, tested with the api-spec's cases). The sound
files are not copied: `apps/web/public/sounds` is an assets directory of the app (`build.gradle.kts`), so they
are `assets/timer/<sound>.mp3`.

At a stop timer's length the service stops the record at exactly start + length (`stopRecordAt`, no mis-tap
rule), re-renders and enqueues the sync, lets the end sound ring out and stops itself; the server's reminder
tick stops it too if the phone died. A timer that keeps going plays until the activity is stopped (4 h at
most). Every render stops the player whose record was stopped, discarded or cleared by the server
(`followTimerRecords`). One run plays at a time: a new one replaces it. While it plays, the service's
notification is the timer's, whatever **Notification while running** says (a foreground service needs one):
"Get ready" with a chronometer counting down and **Cancel**, then "🧘 Meditation of 12:00", the next bell by its
place on the chronometer ("Next gong at 4:00", "Ends at 12:00"), a counting chronometer and **Stop and save** /
**Discard**; `ActivityTimerNotifications` posts no second one for that record.

**Storage.** The `activity_timers` SharedPreferences hold JSON (`ActivityTimerStore.kt`): `config_<widgetId>`
(its types and switches), `timers` (the records the server does not have in their final state yet),
`last_<widgetId>` (the widget's latest finished record, for the Saved, Logged and Undo display) and `totals`.
Every read-modify-write holds one lock and commits. Removing a widget drops its config and last result and
discards the running timer of the account that is signed in; its finished runs still waiting to be sent are still sent. The timers do not use the
Add tab's pending queue.

**Whose a timer is.** All of that is one account's, the one signed in or that last was (`account` in the same file). A
sign-out changes nothing: the widgets go on, and what they log is sent after the account's next sign-in. When
another account signs in, `showWidgetsOf` (`WidgetAccount.kt`) puts it all away under the first one's name
(`<server>/<user>/timers` and so on) and that of the new one in place, so each account has its own widget settings,
timers and totals: a widget it has not set up says "Tap to choose an activity". The sounds stop, and a broadcast draws
the widgets and the notifications again (`changeWidgetAccount`, called by `CredentialsManager.saveCredentials`). A timer
that was running goes on without them, on the server too when that has it; when its account is back, so are the widget and
the notification, not the sounds, and what was not sent is sent. If the widget was removed meanwhile, the timer runs on
at the server, and the next widget set up for its type takes it over. A sync under way for the first account stores what it learns
with that account. **Account & server** counts what is still to be sent (see "Whose an entry is" under
[Navigation](#navigation)); **Delete** there also deletes on the server what already is there, once its account signs in
again, and **Move to this account** there brings the settings of all widgets too, except for a widget already set up
again. What an older version stored is the account's that is signed in at the update, or last was.

## Update channels

Only the `github` build flavor (the APK servers carry and GitHub releases hold) updates itself; the
Google Play and F-Droid builds are updated by their store and share a no-op `SelfUpdate`. See
[Android distribution: GitHub, Google Play and F-Droid](android-stores.md) for the flavors.

**The server is the channel.** The Docker image carries the signed APK built from the same commit, and the app
updates from the server it is signed in to, so app and server stay on the same version: an app signed in to a
server on `:latest` follows the releases, one on `:develop` follows develop.

- `GET /api/status` tells what the server carries as `android_app`: `version_code`, `version_name`,
  `size_bytes` and `sha256`, or null when it carries none.
- `GET /api/android/aurboda.apk` is the file, without authentication. The web app's download links point there,
  or to the latest GitHub release when the server carries none.

The backend reads `apk/aurboda.apk` and `apk/version.json` at the repository root (`/app/apk/` in the image)
once at startup (`apps/backend/src/services/android-app.ts`). `docker.yml` puts them there before the image build;
a build from source has neither and offers no app.

When the app starts signed in, or the user signs in, `SelfUpdate` (`src/github/java/net/aurboda/update/`) asks
that server (`checkForUpdate`) and offers its app when the `versionCode` is higher than its own. An older one is never offered, since
Android refuses a downgrade, and a server from before `android_app` offers nothing. Android's `DownloadManager`
fetches the APK, and it is offered for install only when its SHA-256 is the one the server told; otherwise it is
deleted, with "The downloaded file was damaged. Try again." A finished download from an earlier start is checked the
same way before it is offered. Signing in to another server starts over with that server's app. Android itself
installs an update only when it is signed with the same key as the installed app.

`versionCode` is `git rev-list --count HEAD` (`scripts/release-version.sh`), which grows with every build of a branch.

**GitHub releases** hold the same APK, to install the app without a server that carries it:

| Built from | Release                             |
| ---------- | ----------------------------------- |
| `main`     | `v1.0.<versionCode>`, marked latest |
| `develop`  | pre-release on the fixed tag `beta` |

They also hold a `version.json`. Installs from before the app asked its server read it there
(`releases/latest/download/version.json`, or `releases/download/beta/version.json` in a develop build), and through it
reach a version that does. The tag is `beta`, not `develop`: a tag named like a branch
shadows the branch in git ref resolution (`git fetch origin develop` would fetch the tag). On `main` every release builds the
APK, whether or not it touches `apps/android`, because `v1.0.<versionCode>` is also the release's Docker image tag
(`.github/workflows/release.yml`); its release notes are the release PR's change list.

`.github/workflows/docker.yml` calls `android.yml` before it builds the image. `android.yml` has four jobs, so that
third-party setup actions and npm and Gradle dependencies never run beside the signing key, nor either beside the token
that publishes:

| Job       | Does                                                                                                                               | Holds                                        |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `build`   | Builds the unsigned release APK and writes `version.json`                                                                          | No secrets, a read-only token                |
| `test`    | Runs the unit tests, beside `build`; a failure stops `sign`                                                                        | No secrets, a read-only token                |
| `sign`    | Aligns, signs and verifies the APK, logs the certificate's SHA-256; artifact `aurboda-release-apk` (`aurboda.apk`, `version.json`) | The four `ANDROID_*` secrets, no permissions |
| `publish` | Creates the GitHub release with that artifact's two files; on a push only                                                          | A token that can write releases              |

The image build takes the same artifact, and fails when the APK's version is not the one of its commit.

A manual run (_Actions → Build Android APK → Run workflow_) builds and signs without publishing, which is how
to test a change to the pipeline before it merges. The secrets are listed in
[Docker setup](docker.md#workflow-permissions-and-secrets).

## Emulator runs

A cloud session has no emulator of its own (its VM has no hardware virtualization), so
`.github/workflows/android-emulator.yml` runs one on a GitHub runner, which has KVM. Start it with the
`emulator` label on a pull request (it runs again on every push while the label stays) or by hand
for a branch (_Actions → Android emulator → Run workflow_). It is not a required check.

The job builds the backend image from the same commit, starts it with a throwaway PostGIS
(`tryouts/docker-compose.yml`) on port 8080 and signs up the user `emulator`. It then builds the
`github` debug APK and its tests, boots an API 34 `google_apis` x86_64 emulator (Pixel 6 profile,
made anew for each run: a cached one saved no time and took 2.3 GB per pull request) and runs
`connectedGithubDebugAndroidTest` with the server, user and
password as instrumentation arguments. The app reaches the host at `http://10.0.2.2:8080`,
so the login screenshots show the "Not encrypted" line under the server URL
([Server URL and unencrypted servers](#server-url-and-unencrypted-servers)).
That server carries no app, so no update prompt covers the screens; `UpdateTest` has a run of its own at the end.
Each test makes its Compose rule with `effectsOnTheMainThread()` and waits with `waitUntil`, `settle` or `letRun`, not with
a plain sleep, in which the app's effects stand still.

`SmokeTest` (`src/androidTest`) logs in through the two steps, first typing an email at
`example.invalid` to show the no-provider sentence (`login-no-provider`), then the username
(`login`) and the password (`login-password`), opens Home, Add, Feed, Sync and More, opens
**Notifications** as an embedded page, rotates to landscape (`rotated`; the activity must be the same
one, still on Notifications) and back, follows the page's own link to **Settings**, recreates the
activity (`recreated`; the page must still be Settings), checking each time that More is selected. It checks
that the app renewed its session after the login, presses **Sign out everywhere** on that page
(`signed-out-everywhere-else`; the app must hold a new token that works, and the old one must not), puts
**Strength** in the place of Home on it (`tabs-chosen`; the bar must follow without the page being left), opens that tab
(`chosen-tab`) and puts the usual tabs back over the API, and
then stores a token the server refuses and brings the app
back to the front, which lands on the login screen with the signed-out message (`signed-out`) and takes a
notification out of the shade, but not an ongoing one such as a running timer's, with
a screenshot after each step (by `screencap` to
`/sdcard/Download/aurboda-emulator`, pulled after the run). A system screen over the app, such as
Health Connect asking for access from the Sync tab, gets its own screenshot and is closed with
Back. Without its arguments the test is skipped, so a local `connectedAndroidTest` passes.

`ShareRecipeTest` starts the app with a shared page while signed out, logs in, and checks that the embedded
page is `/meals/share` with the address (`share-…-after-login`); a second share then reaches the running app
(`share-…-while-running`).

`PasskeyTest` creates passkeys in the app: from the login screen it opens **Create an account**,
chooses **Continue without email** on the embedded signup page, types a fresh `pk…` username and
taps **Sign up with passkey** (`signup-page`), waits for Home (`signup-passkey-done`), then opens
**More → Settings**, taps **Add a passkey** and waits until the server lists two passkeys for the
account (`settings-passkey-added`; its screenshots are prefixed `passkey-`). Credential Manager's
prompt cannot be answered on the emulator, so the test sets `PasskeyCreation.creator` to a software
authenticator (`SoftwarePasskeyCreator`: an ES256 key, a `none` attestation, client data with the
server URL as origin); the page, the bridge, the app's RP ID check and the server's verification
are the real ones. Espresso-Web (`onWebView`) drives the pages. For the RP ID check to pass the
server must name the address the emulator uses, so the workflow sets `TRYOUT_WEB_HOST` to
`http://10.0.2.2:8080`, which `tryouts/docker-compose.yml` takes as `WEB_HOST` (its default stays
`http://localhost:<port>`): the RP ID is then `10.0.2.2` and `http://10.0.2.2:8080` an expected
origin.

`PasswordOffTest` turns [password sign-in](sso.md#password-sign-in) off and back on. Over HTTP
(`EmulatorApi.kt`) it logs in as the run's user (the server's first account, so an admin), gives it a
passkey with the software authenticator (the server refuses to turn passwords off for an admin
without another way in), signs up a fresh password-only `pw…` account and turns the switch off
(`PATCH /admin/sign-in-settings`). In the app the `pw…` account logs in with its password and lands
on Settings with the notice to add another way in (`add-method`). **More → Account & server** says that an
entry the test queued for the admin waits (`another-account-waits`); after **Log Out** there, the admin's password is turned away with the server's sentence and the
app stays signed out (`refused`; its screenshots are prefixed `password-off-`). The switch is turned
back on in a `finally`, and the test fails when that does not work, so the other tests find it on.

`OfflineTest` signs up a fresh `off…` account with a goal, opens Goals (`goals-online`), waits until the page has kept
the app itself and its answers, and switches airplane mode on. Goals then opens from the device with the goal and the line
that says so (`goals-in-airplane-mode`), and Sleep, which was never opened, comes up without data (`never-opened-page`).
With airplane mode off the line goes (`back-online`), and **Log Out** deletes what was kept (`logged-out`; its
screenshots are prefixed `offline-`). Airplane mode is switched off again whatever happens. A page on plain `http://` has no
service worker, so the workflow has the WebView treat the server as secure: it writes
`--unsafely-treat-insecure-origin-as-secure=http://10.0.2.2:8080` to `/data/local/tmp/webview-command-line`, which a
WebView reads on a debuggable system image only. Without that the test fails and says so.

`UpdateTest` updates the app from its server. After the run of the other tests,
`scripts/android-emulator-update-run.sh` copies a second debug build, version `1.0.1000000`, and its
`version.json` into the backend's `/app/apk/`, restarts it, and runs this test alone with the `updateVersion`
argument, without which it is skipped. It logs in, waits for the offer (`available`), taps **Update**, waits
until `DownloadManager` is done and the hash is checked (`ready`), and taps **Install**, which opens Android's
installer or its question about installing from this app (`installer`; its screenshots are prefixed `update-`).
It stops there, since a finished install would replace the app under test.

`PageErrorTest` shows an embedded page that the test itself serves on the emulator, so it needs no backend and no
arguments: a `502` with a page (`error-answer`), a refused connection (`no-answer`) and at last the page (`page`), each
after **Retry**. The WebView's callbacks come in an order of their own, which the unit tests only imitate. Its screenshots
are prefixed `page-error-`.

All the other tests start signed out (`signedOutAtStart` in `EmulatorSteps.kt`, which also has the
steps they share, the two-step login among them), so their order does not matter.

The run uploads the `emulator-output` artifact: `screenshots/` (numbered by step), `logcat.txt`
(the whole device log), `backend.log` and the instrumented test reports (`test-report/`, and
`update-test-report/` of the update run); the job summary lists the files. A session that has `gh` (REST calls only) lists it with
`gh api repos/<owner>/<repo>/actions/runs/<run>/artifacts` and downloads the zip from
`gh api repos/<owner>/<repo>/actions/artifacts/<id>/zip`; with only the GitHub MCP tools,
`download_workflow_run_artifact` gives its download URL.

It cannot show what needs a real phone: Health Connect with real data, BLE sensors, the timing of
real notifications, or Google Play services beyond what the `google_apis` image has.
