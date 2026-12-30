# What's new in Aurboda

What changed, newest first, for the people who use Aurboda. The app shows this file on its **What's new**
page, and a new section is what the "new version" notification announces.

One section per release, written when the release is cut (`docs/features/changelog.md`). A line is a bold
headline, at most one more sentence, and a link to the page that says more. What nobody using the app
would notice gets no line.

## 2026-12-30.2

- **Edit a goal right on its card.** The Goals page is one list, with Save, Cancel and Delete on the card you edit, a Reorder button on top, and trends as goals you can make there too. [Read more](docs/features/goals.md#configuring-goals)
- **Set a goal without leaving the chart.** The menu of a chart opens a small form over it that shows your current value, so you only fill in the target, and the bars of a metric have it too. [Read more](docs/features/goals.md#from-a-chart)
- **Choose what is on the Android app's bottom bar.** Up to five pages in your own order, under Menu in Settings, and the app opens on the first of them. [Read more](docs/features/menu.md#the-bottom-bar-of-the-android-app)
- **Sleep as Android keeps its nights.** Thanks to @wolph, a copy that Google Fit or another app writes no longer takes a night's place, and past nights are put right after the update. [Read more](docs/features/sleep.md#overlapping-sleeps)
- **Told when an app stops sending one kind of data.** If Samsung Health, say, sends no heart rate for a week while other data still arrives through Health Connect, you get a notification. [Read more](docs/health-connect.md#when-one-app-or-type-stops)
- **Log out signs out every tab of the browser.** Signing in to another account takes the other tabs along too, and text you have not saved in them is lost. [Read more](docs/account-recovery.md#existing-sessions)
- **Push notifications stop where you are signed out.** Open Aurboda once in a browser where you turned them on before your last password change, and turn them on again in Settings if it asks you to sign in. [Read more](docs/features/notifications.md#browser-push)

## 2026-12-30

- **Challenge friends to improve.** A challenge can count how much each of you gets better, in percent of where you start, on the strength score, VO2 max or one exercise. [Read more](docs/features/challenges.md#improvement-in-percent)
- **A bar at the bottom of the web app on phones.** Home, Timeline, a page of your own choice and the menu are one tap away, and Add starts a timer or logs a meal, a workout or a journal entry. [Read more](docs/features/menu.md#the-bar-at-the-bottom-of-a-narrow-screen)
- **Challenges on a whole fitness assessment.** Everyone takes the same tests, the most points gained wins, and a table sets you side by side test by test. [Read more](docs/features/challenges.md#assessment-challenges)
- **Your progress shows in the challenge's comments.** In the two new kinds of challenge you can choose that a short post tells the others what you improved, at most once a day. [Read more](docs/features/challenges.md#updates-in-the-thread)
- **Pin your pages to the top of the menu.** Up to six, in the order you pin them, in the web app and on the More tab of the Android app. [Read more](docs/features/menu.md#pinning-pages)
- **Tell Aurboda what you track.** Pick from seven areas and the menu hides the pages of those you leave out, which you can change at any time under Customize menu. [Read more](docs/features/menu.md#choosing-by-what-you-track)
- **Switch between the Timeline and a list.** The Timeline and the Data page have a switch between them that keeps the day you are on. [Read more](docs/features/timeline.md#timeline-and-list)
- **Sharing a browser keeps your things yours.** A workout with unsaved sets is offered only to the account it is from, and Log out on the workout's own page asks first. [Read more](docs/features/strength-logging.md#what-is-stored-on-the-device)
- **Your AI assistant has fewer tools to choose from.** About 80 fewer, as related ones have become one, and the old names keep working. [Read more](docs/mcp-server.md#old-tool-names)
- **Update before you use the new challenges.** The Challenge widget of an older Android app stops loading once one of them is in your list, and a friend on an older server cannot join one.
- **Smaller fixes.** Links from a journal entry, an activity or an artist open the Timeline on the right dates, and a workout you finished on another device no longer blocks a new one.

## 2026-12-29.2

- **A way back in the web app on phones.** The bar on top names the page you are on, and a page below a menu page has an arrow that goes back to where you came from. [Read more](docs/features/menu.md#the-bar-on-a-narrow-screen)
- **Tap a card to open its metric.** A metric or sparkline card on a dashboard leads to the metric's own page, which now starts with the trend. [Read more](docs/features/metric-types.md#a-metrics-page)
- **An activity type's page has two tabs.** Your sessions come first, and Settings & fields holds the rest, where you can now change the colour and the parent type too. [Read more](docs/features/activity-types.md#the-types-page)
- **A new blank dashboard opens ready to edit.** It offers a copy of your home or a month in data to start from, and at the top of its page you choose who can see it. [Read more](docs/features/dashboard.md#dashboards-page-and-presets)
- **The Add page remembers When.** Starting now, Earlier or A moment is as you last chose it for that activity type on that device, in the web app and the Android app alike. [Read more](docs/features/activity-timers.md#on-the-web)
- **New goals and challenges start at the top.** The button on top of the page opens the form right there, and a goal is saved when you press Create goal. [Read more](docs/features/goals.md#configuring-goals)
- **Data sources on two tabs.** Live sync shows every source and is where you connect one, and Import history brings in what you have elsewhere. [Read more](docs/data-sources.md#data-sources-page)
- **Details on the Analyze page open in view.** On a phone the details of a row open in a sheet over the page, and closing it leaves you where you were in the table. [Read more](docs/features/correlations.md#where-it-opens)
- **Your AI assistant sees only the tools it can use.** Its tool list leaves out what the connection may not do, and it is answered in your own time zone unless it asks for another. [Read more](docs/mcp-server.md#tool-discovery)
- **Smaller fixes.** The trends of heart rate zones and of HRV asleep, awake or active are no longer empty, Home always has a way to log something, and an activity type can be merged into one below it.

## 2026-12-29

- **A page for all your metric types.** Metric types, under Setup in the menu, lists every kind of number Aurboda keeps for you, built-in or your own, with its latest value. [Read more](docs/features/metric-types.md)
- **Find any single measurement.** A metric's page lists every one, from any date and time you choose, and each opens on its own page, where most can be changed or deleted. [Read more](docs/features/metric-types.md#finding-one-measurement)
- **Choose what an API token may do.** One data source, reading only, chosen parts or everything, with an end date if you want one and a notice before it comes. [Read more](docs/mcp-server.md#bearer-token-for-claude-desktop--api-clients)
- **Connect an AI assistant that can only read.** When it asks for access you choose Full access or Read only, and one you connected before has full access until you connect it again. [Read more](docs/mcp-server.md#full-access-or-read-only)
- **Password sign-in needs a PostgreSQL that asks for passwords.** If yours shares a machine or pod with Aurboda, check it before you upgrade. [Read more](docs/docker.md#postgresql-must-check-passwords)
- **An email address belongs to one account.** Where several accounts had confirmed the same one, the oldest keeps it and the others get a notification to set another. [Read more](docs/account-recovery.md#verifying-the-address)
- **The Android app renews its sign-in by itself.** Update it, since an older app can be signed out after 30 days, and Settings in the app now has Sign out everywhere too. [Read more](docs/android-app.md#the-apps-session)
- **Smaller fixes.** Synced measurements you edit or delete stay that way, challenge standings load when a member has left Aurboda, maps no longer cover dialogs, and the sign-in provider form shows the redirect URI.

## 2026-12-28.2

- **The Android app updates from your own server.** It is offered the version its server carries instead of the newest one on GitHub, and the download links point there too. [Read more](docs/android-app.md#update-channels)
- **Reactions and replies on your own post's page.** You now see who liked the post and what people answered there, as on the Feed page.
- **Old events deleted in Nextcloud go away here too.** In a calendar you chose from your connected Nextcloud, a deleted event is removed at the next read, however old it is. [Read more](docs/nextcloud.md#how-sync-works)
- **A troublesome calendar no longer gets in the way.** A failing one is tried again after its usual interval, one whose sign-in was refused only once you change it, and a broken or very large one cannot hold up the server. [Read more](docs/calendars.md#auto-sync)
- **Behind an auth proxy, fetch the open paths again.** The Android app downloads its updates from a new path, which has to be let through. [Read more](docs/api-endpoints.md#proxy-path-patterns)

## 2026-12-28

- **Log a meal from a recipe's web address.** Paste the address where you add food, say how many portions you ate, and the recipe with its nutrition is on the meal and kept among your foods. [Read more](docs/features/recipes.md)
- **Share a recipe to Aurboda.** With the Android app, or the web app installed on Android, share a recipe page from the browser and pick the meal it goes on. [Read more](docs/features/recipes.md#sharing-a-page-to-aurboda)
- **Recipes without numbers can be worked out.** Match the ingredients to foods and Aurboda adds up the nutrition, and it remembers your matches for the next recipe. [Read more](docs/features/recipes.md#working-it-out-from-the-ingredients)
- **Your recipe sites, searched with your foods.** Keep a list of the sites you use, and the food search finds recipes in those that are Byggvir collections. [Read more](docs/features/recipes.md#recipe-sites)
- **Sign in to a Byggvir collection.** Your private recipes and drafts there can then be found and logged too, and Aurboda can only read them. [Read more](docs/features/recipes.md#signing-in-to-a-collection)
- **Notice when a recipe has changed.** A recipe you log again is compared with its page, and you choose whether to take the new numbers. [Read more](docs/features/recipes.md#when-a-recipe-changes)
- **Numbers that are a minimum say so.** When a recipe or one of its ingredients lacks some values, the food, the meal and the day's totals show ≥ in front. [Read more](docs/features/recipes.md#minimums-in-meals)
- **A page of its own for adding food on a phone.** It has search, the barcode scanner, your recent recipes and the foods you log most often in that meal. [Read more](docs/features/meals.md#adding-food-on-a-phone)
- **Treadmill sessions are logged by default.** The Android Live screen says what happened to each session, offers to log one the switch missed, and keeps the phone's screen on. [Read more](docs/android-app.md#live-sensors)
- **Admins can cancel outstanding invitations.** One button stops every invitation link created so far, and a new one lasts at most 30 days. [Read more](docs/admin.md#invitations)
- **Calendar addresses and the RescueTime key stay on the server.** Settings show only a calendar's host, and API clients and connected assistants no longer get the address or the key. [Read more](docs/calendars.md#through-the-api)
- **A restored Android app asks you to sign in again.** The sign-in and health data waiting to be sent are left out of Android's cloud backup. [Read more](docs/android-app.md#backups)
- **Behind an auth proxy, fetch the open paths again.** Signing in to a Byggvir collection needs two new paths let through. [Read more](docs/api-endpoints.md#proxy-path-patterns)
- **Self-hosted servers run with fewer rights.** The backend no longer runs as root in the image, and browsers now enforce the content security policy, with a setting to turn that off. [Read more](docs/docker.md#architecture)
- **Smaller fixes.** An activity file that cannot be read says why, one of two calendars with the same name can be removed, and error messages no longer show database or network details.

## 2026-12-26

- **Link previews in the feed.** A post that links to a web page shows a card with the page's title, description and picture, and long links from Mastodon are shortened. [Read more](docs/features/feed.md#link-previews)
- **Sign in to other apps with your Aurboda account.** Apps that speak Mastodon's API, such as the comment server Oratorium, can sign you in and post for you, and Settings lists them under Connected apps. [Read more](docs/mastodon-api.md)
- **Connect Nextcloud.** Sign in to your Nextcloud under Data sources and choose which of its calendars to follow, private ones included. [Read more](docs/nextcloud.md)
- **Birthdays and anniversaries from Nextcloud contacts.** Pick contacts and each becomes a person, or joins one you have, with dates that follow the contact until you change them. [Read more](docs/nextcloud.md#contacts)
- **Import activity files from a Nextcloud folder.** FIT, GPX and TCX files that land in a folder you choose are imported by themselves. [Read more](docs/nextcloud.md#activity-files)
- **Recurring calendar events.** A repeating event shows on every day it happens, and an event removed from the calendar goes away here too. [Read more](docs/calendars.md)
- **More calendar links work.** A webcal link is accepted as it is, and a private feed can be given a user name and password. [Read more](docs/calendars.md#user-setup)
- **Open a post or account from another server.** A Mastodon server's link for interacting from your own server now opens the post or account in Aurboda. [Read more](docs/features/feed.md#interacting-from-another-server)
- **Goal bars change colour as you get closer.** The colour follows how near the goal is, and a reached goal is still a distinct green. [Read more](docs/features/goals.md#reading-the-bar)
- **Log a treadmill activity from the belt speed.** With a treadmill connected on the Android Live screen, a switch logs the walk or run by itself when the belt stops. [Read more](docs/android-app.md#live-sensors)
- **Sign out everywhere.** Settings has a Sessions section that ends the account's other sessions, and a browser that is not used for 30 days is signed out. [Read more](docs/account-recovery.md#sign-out-everywhere)
- **A changed account email tells the old address.** The previous address gets a mail, and the new one can recover the account only after three days. [Read more](docs/account-recovery.md)
- **A weak password gets a warning.** A short or much used password is still accepted when signing up or changing it, with a warning and a passkey suggested instead. [Read more](docs/passkeys.md#password-signup-fallback)
- **The Android app keeps its place.** Rotating the phone or switching between light and dark no longer sends you back to a tab's first page. [Read more](docs/android-app.md#rotation-and-recreation)
- **The Android app takes an unencrypted server only on your own network.** An http address on a home network shows a warning, and one on a public host is refused. [Read more](docs/android-app.md#server-url-and-unencrypted-servers)
- **API tokens and connected assistants can do less.** Deleting the account, exporting the database, pairing a device and changing how people sign in now need a signed-in session. [Read more](docs/mcp-server.md#what-needs-a-signed-in-session)
- **Joining a challenge from a link takes a click.** The join page shows the challenge first and joins only on its Join button. [Read more](docs/features/challenges.md#using-it-in-the-web-app)
- **Behind an auth proxy, fetch the open paths again.** Strava's webhook moved to a secret path, and apps that sign in with Aurboda need theirs let through. [Read more](docs/api-endpoints.md#proxy-path-patterns)
- **Smaller fixes.** A Zero export imports every fast when several share a key, and Withings' Sync Now says why a sync did not work.

## 2026-12-23

- **Withings sync.** Where the admin has set it up, connect Withings and weight, body composition, blood pressure and more arrive within seconds of a reading. Thanks to jswetzen. [Read more](docs/withings.md)
- **Wahoo sync.** Where the admin has set it up, connect Wahoo and every workout from an ELEMNT, a KICKR or the Wahoo app comes in with its track. Thanks to jswetzen. [Read more](docs/wahoo.md)
- **Import activity files from a Dropbox folder.** Where the admin has set it up, FIT, GPX and TCX files that land in a Dropbox folder you choose are imported by themselves. Thanks to jswetzen. [Read more](docs/dropbox.md)
- **Import your fasts from Zero.** Upload the Zero app's data export, password-protected or not, and each fast becomes an activity. Thanks to jswetzen. [Read more](docs/data-import.md#zero)
- **Apple Health imports get sleep and workouts right.** Workouts keep their real length, two apps' records of one workout both stay, and nights with only time in bed are kept. Thanks to jswetzen. [Read more](docs/data-import.md#apple-health)
- **Oura data arrives as it happens.** Oura's push events are now checked by their signature and accepted, so new data no longer waits for the next sync. Thanks to jswetzen. [Read more](docs/oura.md#webhook-push-near-real-time)
- **Every link in the app is a real link.** Middle-click, open in a new tab, copy or bookmark any link in the app.
- **Smaller fixes.** Oura and Strava no longer drop their connection when two syncs renew the sign-in at the same time.

## 2026-12-20

- **The Android Metric widget loads far less data.** A month of a frequently sampled metric such as heart rate is read as about 120 averages and the latest sample instead of every sample. [Read more](docs/android-app.md#home-screen-widgets)
- **Smaller fixes.** A goal under its minimum uses the same amber as the challenge charts, and the admin's count of password-only accounts corrects itself after a passkey count fails.

## 2026-12-18

- **Sign in with your email's own provider.** Type your email and Aurboda finds your identity provider and registers with it by itself, where the admin allows it. [Read more](docs/sso.md#providers-found-from-the-email-dynamic-registration)
- **Sign in starts with your username or email.** Then comes your password or your provider, a passkey is offered as the page opens, and signup starts with an optional email. [Read more](docs/sso.md#identifier-first-sign-in)
- **Admins can turn off password sign-in.** A Sign-in section in admin settings has the switch and can show found providers on the login page, and a user with another way in can remove their password. [Read more](docs/sso.md#password-sign-in)
- **Create passkeys in the Android app.** Sign up with a passkey, or add one in Settings, without leaving the app. [Read more](docs/passkeys.md#creating-passkeys-in-the-android-app)
- **Metric and Last night widgets on Android.** Put one metric with its sparkline, or last night's score, duration and sleep stages, on your home screen. [Read more](docs/android-app.md#home-screen-widgets)
- **Goals below their minimum show amber.** The Goals page, the dashboard card and the Android widget colour a goal under its minimum amber instead of grey. [Read more](docs/features/goals.md#the-goals-page)
- **The app checks a passkey's domain.** The Android app accepts a passkey only for its server's host or a parent domain, so a self-hosted app on a sibling host must point under the passkey domain. [Read more](docs/passkeys.md#linking-the-android-app-to-your-domain)
- **Smaller fixes.** Period days outside a shorter Garmin period count again, an SSO signup with an email another account verified is refused, and Gemini no longer flags read-only MCP tools.

## 2026-12-17

- **Sign up and link sign-in providers in the Android app.** Create an account, with a password or a provider, and link a provider from Settings without leaving the app. [Read more](docs/sso.md#in-the-android-app)
- **The app stays signed in after a password change.** Changing your password in the app's Settings no longer signs the app out. [Read more](docs/account-recovery.md#existing-sessions)
- **Back scratch and heel to buttock are scored.** The mobility battery now gives these two tests a level against adult norms. [Read more](docs/features/mobility-battery.md#where-the-levels-come-from)
- **Every day of a period counts.** With Health Connect alone, duration charts now count each day of a period, not only the first. [Read more](docs/health-connect.md#menstruation-and-sexual-activity)
- **Your timers first in the widget picker.** The Android timer widget lists the activity types you gave timers at the top. [Read more](docs/features/activity-timers.md#on-android)
- **Treadmill climb survives a dropout.** A treadmill that reconnects keeps its climb, the last seconds are sent when you stop, and bikes and rowers are no longer listed as treadmills. [Read more](docs/android-app.md#live-sensors)
- **Smaller fixes.** A reaction press within 100 ms of the circle counts as a false start, Media bars follow your time zone, and a scrobble sent again no longer empties its album.

## 2026-12-16.3

- **Timers with bells and gongs.** Give an activity type timers with a count-in, interval bells and a length, start one from the activity timer card or an Android widget, and it rings with the screen off. [Read more](docs/features/activity-timers.md#timers-with-sounds)
- **Time your holds.** Planks and dead hangs get a hold timer with a goal sound under Time it, in a live strength session or on a timed Fitness test, and rest can now end with a sound. [Read more](docs/features/strength-logging.md#timed-holds)
- **Media top lists go past 25.** Show more goes on to the top 1,000 and says how many artists, albums or tracks there are. [Read more](docs/media.md#media-page)
- **Smaller fixes.** Journal entries no longer suggest a link for every scrobble or for each of a day's repeated activities.

## 2026-12-16.2

- **A Media page for what you listen to.** Explore, Media shows your top artists, albums and tracks for any period, filtered to music, spoken word or video, with a page per artist. [Read more](docs/media.md#media-page)
- **Large imports finish.** A big Last.fm history no longer fails with a 504 or sends a part twice, and plays with very long titles import; import the same file again to fill in what was missed. [Read more](docs/data-import.md#how-it-works)
- **One streak notification per goal.** A streak milestone is now told in the morning plan or the last call instead of in a notification of its own. [Read more](docs/features/notifications.md#goal-streaks)
- **Smaller fixes.** The export steps on the import pages link the sites they name.

## 2026-12-16

- **Follow Garmin's heart rate zones.** With a Garmin Personal API key, Settings can take your zones from Garmin, and zone charts, goals and calories then use them. [Read more](docs/features/hr-zones.md#4-garmins-zones-when-you-choose-them)
- **A Challenge card on the dashboard.** It shows one challenge's race chart and leaderboard, for a challenge you host or have joined. [Read more](docs/features/dashboard.md#challenge)
- **Strength plans remind you on the day.** A notification on a plan's planned day, and training instructions that an assistant reads before it plans for you. [Read more](docs/features/strength-plans.md#reminder-on-the-planned-day)
- **Hear when a goal goes over its maximum.** For example more than 12 shoulder sets in a week. [Read more](docs/features/goals.md#over-the-maximum)
- **A renamed activity type keeps its icon.** Icons follow types and screen time categories through renames and merges, and a name in any script gets its own type.
- **Smaller fixes.** A live strength session whose plan was deleted saves again, check-ins count on their own day, set counts no longer round up to a goal, and the app retries sign-in options when online.

## 2026-12-15.3

- **Pano Scrobbler shows your listens from Aurboda.** The Last.fm page gives each scrobbler app the server address it expects, and Pano's history and scrobble count read what Aurboda has stored. [Read more](docs/lastfm.md#scrobble-straight-to-aurboda)
- **The Android menu follows your settings.** Hidden pages and the Admin entry now apply in the app, and the Add tab's list of waiting entries updates as they are sent. [Read more](docs/android-app.md)
- **Smaller fixes.** A person on a merged or edited activity counts once in charts and on their page, and the app's sign-in buttons come back after it was opened offline.

## 2026-12-15.2

- **Scrobble straight to Aurboda.** Web Scrobbler, Pano Scrobbler, Navidrome, Jellyfin and other apps that speak ListenBrainz or GNU FM send your plays to Aurboda with an API token. [Read more](docs/lastfm.md#scrobble-straight-to-aurboda)
- **Import your whole Last.fm history.** Data sources, Import reads the scrobbles CSV from lastfm.ghan.nl, and plays already in Aurboda are not stored twice. [Read more](docs/data-import.md#lastfm)
- **Change your password in Settings.** Settings has a Password section, and a change or a reset now signs out your other sessions. [Read more](docs/account-recovery.md#changing-the-password-in-settings)
- **A memory span test.** Log, Tests has a test where you tap back a sequence of lit squares, and both tests chart their results right on their cards. [Read more](docs/features/tests.md#memory-span-span-v1)
- **Followers on servers that are gone get removed.** Posts reach each server in order, a server down for a week is tried once a day, and after 30 days its followers are removed. [Read more](docs/features/feed.md#delivery-queue)

## 2026-12-15

- **Treadmill speed and climb over Bluetooth.** The Android Live screen connects to a treadmill that speaks Bluetooth FTMS, such as many gym consoles, and records speed, climb and distance. [Read more](docs/android-app.md#live-sensors)
- **A reaction time test.** Log, Tests has a three-minute reaction time test, and its results become metrics you can chart. [Read more](docs/features/tests.md#reaction-time-reaction-v1)
- **Strength in pounds, with your own rest and weight step.** The strength pages can show pounds, the rest timer and weight step follow your settings, and the Android app keeps the screen on in a live session. [Read more](docs/features/strength-logging.md#weight-unit)
- **Hear when a data source stops syncing.** A notification tells you when a connected source refuses the sync or has sent nothing for a while. [Read more](docs/features/notifications.md#sync-alerts)
- **Goals on weekly sets per muscle group.** For example at least 10 chest sets a week, or 6 to 12 shoulder sets. [Read more](docs/features/goals.md#measure-goals)
- **Compare an activity with the same hours on days without it.** Activity impact in Analyze can show that comparison, and in a breakdown by a data field small groups fold into Other. [Read more](docs/features/correlations.md#compared-with-days-without-it)
- **More from Health Connect, and less that can't be true.** Menstruation, sexual activity and breathing sessions are imported, and impossible values such as a night of mostly deep sleep are left out. [Read more](docs/health-connect.md#plausibility-limits)
- **Hear when someone joins your challenge, and how you placed.** The host is told of each new member, and when a challenge ends every member gets their place in the final standings. [Read more](docs/features/notifications.md#challenges)
- **Smaller fixes.** Garmin's resting heart rate, stress and SpO2 land on your local day, Health Connect retries a failed type once, and recent activities show the average heart rate of workouts recorded in the app.

## 2026-12-13

- **How to measure, right on the Fitness page.** A test with instructions in the catalogue, such as heel to buttock or back scratch, opens a How to measure section under its row. [Read more](docs/features/fitness-scorecard.md#the-page)
- **Longest steady effort comes only from endurance workouts.** Runs, rides, walks, swims and the like count, while strength sessions, classes and intervals no longer do, and earlier workouts are recalculated. [Read more](docs/features/workout-efforts.md#longest-steady-effort)

## 2026-12-12.2

- **Health Connect brings in your whole history.** The first sync imports everything Health Connect lets Aurboda read, page by page, and Allow History Access on the Sync tab reaches past 30 days. [Read more](docs/health-connect.md#the-first-sync-an-import)
- **Add the other side of a fitness test.** A test with a result still offers Add on the Fitness page, and a left/right test lists and links both sides. [Read more](docs/features/fitness-scorecard.md)
- **Daily totals stay on their day.** A day's total sent again after travel no longer counts twice, and Garmin's daily totals land on the right day from UTC+12 on. [Read more](docs/garmin.md)
- **Smaller fixes.** Health Connect also imports in the background and corrects a day whose records were deleted, and a failed search-indexing save stays on screen.

## 2026-12-12

- **Sync Apple Health from your iPhone with Health Bridge.** Pair the Health Bridge app with a QR code under Data sources, and it keeps sending steps, heart rate, sleep, workouts and body measurements. [Read more](docs/health-bridge.md#set-up)
- **Choose where your daily calories come from.** "Calories from" under Data sources, Aurboda, can read Garmin's, Health Connect's or Apple Health's daily totals instead of Aurboda's own. [Read more](docs/features/calories.md#calories-from-a-provider)
- **Smaller fixes.** A live heart rate sensor no longer uses up Health Connect's write allowance, and west of UTC the first of a month's daily total no longer overwrites an earlier day's.

## 2026-12-10.2

- **Choose which public pages search engines may index.** A switch per kind under Search engines and AI in Settings, all off until you turn one on, and only public items are ever indexed. [Read more](docs/search-engines.md#the-owners-switches)
- **Health Connect sync stays inside Android's request limit.** The app spends far fewer reads per sync, pauses when Health Connect says stop and shows when it tries again. Thanks to FxMorin. [Read more](docs/health-connect.md#rate-limits-and-the-request-budget)

## 2026-12-10

- **Check-ins can repeat like a calendar event.** Schedule one every other week, monthly or yearly, and it stays due until you answer it. Thanks to FxMorin. [Read more](docs/features/check-ins.md#recurrence)
- **The Android app can record the phone's own sensors.** Light, air pressure, temperature, humidity and sound level become metrics to chart; off by default and set per phone. Thanks to FxMorin. [Read more](docs/phone-sensors.md)
- **Smaller fixes.** Reconnecting Garmin keeps the history already asked for, a long Oura history is imported in steps, and screen time names websites as sites.

## 2026-12-08

- **Oura brings activity, SpO2, stress, workouts and heart rate.** Your whole Oura history is imported, also on existing connections, and sleep HRV, resilience and cardiovascular age fill in. [Read more](docs/oura.md#history)
- **Connect with Garmin asks Garmin for your earlier data.** Share historical data on Garmin's page when you connect; Aurboda tells you when Garmin does not send it, and the Garmin export fills the gap. [Read more](docs/garmin.md#history-backfill)
- **A Garmin Personal API key syncs everything it offers.** Weight, hydration, fitness age, nutrition logs and menstrual cycle arrive next to what the key already brought. [Read more](docs/garmin.md#personal-api-key)
- **A Garmin export fills in all-day heart rate and stress.** Activities the export only lists are created from the list, and Apple Health steps are no longer counted twice across export parts. [Read more](docs/data-import.md#garmin-connect)
- **Browser time by website, from ActivityWatch.** A device you opt in reports its browser tabs, and screen time categories can sort the time by site. Thanks to strazto. [Read more](docs/features/screentime-categories.md#browser-time-by-site)
- **Auto-shared posts now carry the activity's description.** Check your rules if you write descriptions that are not meant for followers. [Read more](docs/features/auto-share-rules.md)
- **How to measure, on the metric page.** Mobility tests show how to do the test and where to read more. [Read more](docs/features/metric-catalog.md#how-to-measure)
- **Smaller fixes.** Mapping an Oura tag to a new activity name works, signing up during an MCP sign-in ends where it should, and the scorecard card has room for its areas.

## 2026-12-07

- **A fitness scorecard, scored like the strength score.** Start from Galpin's assessment on the new Fitness page, adjust its areas, tests and levels, and follow the score daily or on a dashboard card. [Read more](docs/features/fitness-scorecard.md)
- **A mobility battery to log in one go.** A check-in form for knee to wall, sit and reach, deep squat and more, scored in the scorecard's Mobility area. [Read more](docs/features/mobility-battery.md)
- **Heart rate recovery and longest steady effort, read from your workouts.** Both fill the scorecard's cardio rows without a separate test. [Read more](docs/features/workout-efforts.md)
- **A reminder before a test result goes stale.** The scorecard tells you when a result is about to leave its window, so you know when a retest counts. [Read more](docs/features/fitness-scorecard.md#reminders)
- **Fat-free mass index from your body composition.** Stored daily, and a source with jumpy body fat readings can be left out. [Read more](docs/features/fat-free-mass-index.md)
- **A clearer Add page.** Choose Starting now, Earlier or A moment and the form asks only for the times that need, on the web and in the Android app. [Read more](docs/features/activity-timers.md#on-the-web)
- **An Activity timers card for dashboards.** Start and stop up to four timers with one tap from Home, on the web and in the Android app. [Read more](docs/features/dashboard.md#activity-timers)
- **Smaller fixes.** A running activity's page shows its metrics up to now, each challenge member keeps one chart colour, and admins find Admin in the Android app's menu.

## 2026-12-06

- **Activity timers: start and stop an activity with one tap.** Android widgets for one type or up to four, working offline, with a one-tap mode for things like medication; on the web, a Running list with Stop. Thanks to FxMorin. [Read more](docs/features/activity-timers.md)
- **VeryFit sleep scores reach Aurboda.** The score and sleep stages the IDR01 ring's app writes into Health Connect now show up as your sleep score and stage minutes. [Read more](docs/health-connect.md#veryfit-sleep-results)

## 2026-12-05

- **Import Apple Health, Oura and Withings exports.** Years of history from each app's export, without doubling what another source already brought in. [Read more](docs/data-import.md)
- **Import FIT, GPX and TCX files from any device.** Loose or zipped; an activity already here from another source gets the file's route instead of a copy. [Read more](docs/data-import.md#activity-files)
- **Cronometer import in the Import section.** Importing the same CSV again no longer duplicates meals. [Read more](docs/features/meals.md#cronometer)
- **Imports retry what they missed.** A Strava activity imported without its file gets it on a later run, and a Garmin re-run skips the files with no activity in them. [Read more](docs/data-import.md#activities-without-their-file)
- **Merged people carry through your analyses.** A correlation, people trigger or article that names someone merged away reads as the person kept. [Read more](docs/features/people.md#merging)
- **Steadier ActivityWatch uploads.** A new server, account or device name gets the whole history, and a damaged checkpoint no longer stops the desktop uploader. Thanks to strazto. [Read more](docs/activitywatch.md#history-and-progress)
- **Screen-time categories: suggested defaults load again.** A category whose parent has no category of its own now shows under a group row. [Read more](docs/features/screentime-categories.md)
- **No more half copies of a place visit.** Visits cut at a day's edge are no longer stored twice, the existing copies are cleaned up, and unnamed stays show grey on the Timeline. [Read more](docs/features/timeline.md#location)
- **Signing up while connecting an AI assistant returns to its consent screen.** [Read more](docs/mcp-server.md)
- **Smaller fixes.** The activity chart leaves out the hourly weather, which its Weather row already shows, and goal streaks roll over at midnight.

## 2026-12-03.2

- **What's new in Aurboda, with a notification for each release.** Help & support gains What's new and Blog tabs, and a new release now shows up in your notifications. [Read more](docs/features/changelog.md)
- **Screen time in the menu, with a list of uncategorized apps.** Put an app or a window title into a category straight from the list; a rule change no longer waits for the recategorizing. [Read more](docs/features/screentime-categories.md#uncategorized-apps)
- **ActivityWatch uploads your whole history.** Desktop and Android catch up page by page from the beginning, upgraded installs included, and nothing is lost when an upload fails. Thanks to strazto. [Read more](docs/activitywatch.md#history-and-progress)
- **Screen time you edited stays as you left it.** Screen-time activities are rebuilt per device without duplicates, around the ones you deleted or added a note to. Thanks to strazto. [Read more](docs/activitywatch.md#screen-time-spans)
- **The Timeline's Location lane shows your place visits again.** [Read more](docs/features/timeline.md#location)

## 2026-12-03

- **ActivityWatch on Android syncs again.** ActivityWatch 0.14 put its local API behind a key; the app can now be given that key. Thanks to strazto. [Read more](docs/activitywatch.md)

## 2026-12-02

- **Merge two people into one.** For when the same person ended up in People twice; a merge can be undone. [Read more](docs/features/people.md#merging)
- **Named API tokens.** Make one per device or script under Settings and revoke it alone; one also serves as the OwnTracks password. [Read more](docs/owntracks.md)
- **AI assistants sign in through the web login.** Connecting over MCP now uses your normal login, passkeys included, and asks for your consent. [Read more](docs/mcp-server.md)
- **A live sensor you stop stays stopped.** Stop and Disconnect in the Android app no longer reconnect by themselves. [Read more](docs/android-app.md#live-sensors)

## 2026-12-01

- **Goal streaks.** Goals count the days in a row you met them, on the Goals page and the Android widget, with optional nudges. [Read more](docs/features/goals.md#streaks)
- **Import a Polar Flow export.** [Read more](docs/data-import.md#polar-flow)
- **Endpoint lists for auth proxies.** Self-hosters get generated lists of which paths must stay open behind a proxy. [Read more](docs/api-endpoints.md)

## 2026-11-30

- **Import Google Takeout.** Google Fit and Health history, without doubling what another source already brought in. [Read more](docs/data-import.md#google)
- **Passkey login works in the Android app.** [Read more](docs/passkeys.md)
- **Strava routes in full detail.** Importing your Strava archive sharpens the coarse routes the sync brought in. [Read more](docs/data-import.md#coarse-routes)

## 2026-11-29

- **Import your Strava and Garmin Connect exports.** Upload the archive the service gives you and your history comes along. [Read more](docs/data-import.md)
- **Weather.** An opt-in source adds the hourly weather where you were, shown on activities and journal entries. [Read more](docs/open-meteo.md)
- **A started strength session stays started.** Leaving asks first, and finishing shows a summary. [Read more](docs/features/strength-logging.md#live-sessions)
- **All time on a chart starts at your first data.**

## 2026-11-27

- **A context line on journal entries.** Each entry can show what the day held, such as sleep, steps or weather; you choose what. [Read more](docs/features/journal.md#context-line)

## 2026-11-25

- **Search ignores accents.** Typing "asa" finds Åsa among people and tags.
- **Tag suggestions while you write a journal entry.** [Read more](docs/features/journal.md#tags)

## 2026-11-24

- **Chart your journal.** Count entries over time, broken down by tag or person. [Read more](docs/features/journal.md#charts)
- **Step through an entry's pictures.** The picture viewer has arrows, and an entry links to the Timeline at its time. [Read more](docs/features/journal.md#pictures-and-recordings)

## 2026-11-23

- **A new Strength page.** Muscles first, then Workouts, Exercises and Progress, with the strength score kept day by day. [Read more](docs/features/strength-score.md)
- **A page per journal entry.** Read or write it on its own page, with pictures inline in the text and tags you can merge. [Read more](docs/features/journal.md)
- **Data sources by what they bring.** The page shows which source gives which data, and where two overlap. [Read more](docs/data-sources.md)
- **Break a chart down by who you were with.** [Read more](docs/features/people.md#in-charts)
- **Edit a dashboard card in place.** [Read more](docs/features/dashboard.md#editing-the-dashboard)

## 2026-11-22

- **Latest activities on Home.** A dashboard card lists what you did most recently. [Read more](docs/features/dashboard.md#widget-types)
- **The Android menu matches the web menu.** [Read more](docs/features/menu.md)

## 2026-11-21

- **The menu is grouped into sections.** Log, Training, Explore, Sharing and Setup. [Read more](docs/features/menu.md)
- **Relate a journal entry to people and activities.** [Read more](docs/features/journal.md#related)
- **The WHO-5 well-being check-in.** A ready-made form to start from. [Read more](docs/features/check-ins.md)

## 2026-11-20

- **Journal.** Dated entries in your own words, with pictures, recordings, templates, tags and search. [Read more](docs/features/journal.md)
- **Check-ins and routines.** Short forms you fill in on a schedule, logged as metrics or activities. [Read more](docs/features/check-ins.md)
- **People.** Private profiles with the dates that matter, and who an activity was with. [Read more](docs/features/people.md)
- **Browser push and a live bell.** Notifications can reach your browser, and the bell updates without a reload. [Read more](docs/features/notifications.md#browser-push)

## 2026-11-19

- **Comment threads on challenges.** Hosts and participants can talk under a challenge, also across servers. [Read more](docs/features/challenges.md#comment-thread)
- **Set your time zone on the web.**

## 2026-11-18

- **Reminders.** Recurring reminders to log or do something. [Read more](docs/features/reminders.md)
- **Choose which pages the menu shows.** [Read more](docs/features/menu.md#choosing-which-pages-show)
- **Training load counts every workout type.** Also after activities were merged or retyped by a rule. [Read more](docs/features/training-load.md)

## 2026-11-17

- **Strength score.** One number for how strong you are, from the lifts you log. [Read more](docs/features/strength-score.md)
- **Muscle recovery.** See which muscles are rested and which you trained recently. [Read more](docs/features/muscle-recovery.md)
- **Planned workouts.** Plan a strength workout ahead and start it from the plan. [Read more](docs/features/strength-plans.md)
- **Connect with Garmin.** Garmin's own sign-in, with new data pushed as soon as Garmin has it. [Read more](docs/garmin.md#connect-with-garmin)

## 2026-11-16

- **Single sign-on.** An admin can let people sign in through an OpenID Connect provider. [Read more](docs/sso.md)
- **A bell per followed tag.** Choose which followed tags notify you of new posts. [Read more](docs/features/notifications.md)
- **Analyze reads longer periods and activity subtypes.** [Read more](docs/features/correlations.md)

## 2026-11-14

- **Notifications.** One bell for everything, on the web and in the Android app, with a switch per kind. [Read more](docs/features/notifications.md)
- **An exercise catalogue.** Pick exercises from a built-in list that knows which muscles each one trains. [Read more](docs/features/exercise-catalog.md)
- **Garmin Personal API key.** A second way to connect Garmin, with a reminder before the key expires. [Read more](docs/garmin.md#personal-api-key)
- **Location from Home Assistant.** [Read more](docs/home-assistant.md)

## 2026-11-12

- **Articles look right on Mastodon.** The editor previews a post as Aurboda and as Mastodon show it, and takes pictures. [Read more](docs/features/feed.md)

## 2026-11-10

- **Follow hashtags.** Posts with a tag you follow arrive in your feed, also from other servers. [Read more](docs/features/feed.md)
- **Quote posts.** [Read more](docs/features/feed.md)

## 2026-11-07

- **A new look and a welcome page.** The Fjord theme, a page that says what Aurboda is, and a Get started guide on Home. [Read more](docs/features/dashboard.md#get-started-guide)

## 2026-11-05

- **Share an exercise.** A public page for one exercise with your progress in it. [Read more](docs/features/sharing.md#shared-exercises)

## 2026-11-04

- **Challenge posts with a standings chart.** Sharing a challenge shows who leads. [Read more](docs/features/challenges.md)
