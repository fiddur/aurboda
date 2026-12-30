# The menu: pinning pages, and choosing which show

## How the menu is laid out

The web sidebar and the phone menu (☰) show **Home** and **Add** on top, then the pages you
[pinned](#pinning-pages), then five sections that open and close: **Log** (Journal, Meals, Check-ins, Tests, Reports, People), **Training** (Strength, Fitness,
Training load, Routes, Segments), **Explore** (Timeline, Media, Data, Chart, Analyze, Goals, Places),
**Sharing** (Feed, Dashboards, Challenges) and **Setup** (Data sources, Activity types, Metric types,
Screen time, Rules, Reminders, and Admin for admins), and a small [Customize menu](#customize-menu) link. At the bottom are Help & support, Settings (with your user name) and Log out.

Several sections can be open at once, and which are open is remembered in the browser
(`menu-open-sections` in local storage), shared by the sidebar and the phone menu; at first they are
all closed. Opening a page opens its section by itself, and you can still close it by hand. A closed
section that holds the current page is marked, so you can see where you are; a page that shows pinned does
neither. With the sidebar
collapsed, each section is one icon that opens its links in a panel beside it. The menu is defined once, in
`packages/api-spec/src/menu.ts` (`NAV_TOP_LINKS`, `NAV_SECTIONS` and the footer and app-only
links): the web menus read it, and `pnpm generate` writes it as Kotlin for the Android app's More
tab, which shows the same sections with the same pages, Admin left out (see
[the Android app](../android-app.md#navigation)). The app adds its own entries around them:
Notifications on top (above the pinned pages), and Help & support, Settings, the Audit log and its native
screens at the bottom. Home, Add and the native Sync screen are among them only while they are not on
[its bottom bar](#the-bottom-bar-of-the-android-app).

### Customize menu

The last entry under the sections, **Customize menu**, goes to Settings → [Menu](#choosing-which-pages-show). When pages
are hidden it says how many, "Customize menu (9 hidden)", the same number as in Settings. It is in the sidebar, in the
collapsed sidebar as an icon, in the phone menu and in the Android app's More tab. Its address is `/settings#menu`
(`CUSTOMIZE_MENU_LINK` in `menu.ts`).

### The bar on a narrow screen

On a narrow screen the web shows a bar on top: ☰, the logo (a link to Home), the page's name and the
[bell](notifications.md#the-bell). A page of the menu has its menu name there. A page below one, such as a meal, a
metric or a workout, shows a **←** in front of ☰ instead of the logo, and the name of what it shows
("Lunch", "Weight"); a long name is cut short.

**←** goes back to the page you came from. When there is none in the app, because the page was opened from a link or a
bookmark or comes right after signing in, it goes to the page above: a meal to Meals, an activity to the Timeline, a
metric to Metric types. That page is also the link's address, so it can be opened in a new tab. Which page is above
which is `parentPathFor` in `apps/web/src/components/nav-links.ts`; a page names itself, and the page above where its address does not tell, with `usePageTitle`
(`apps/web/src/utils/pageTitle.ts`). The Android app shows its own bar instead.

### The bar at the bottom of a narrow screen

When you are signed in, a narrow screen (60em, about 960 px, or less) also has a bar at the bottom, within reach of a thumb:

- **Home** and the **Timeline**.
- **Add** (+), which opens [Quick capture](#quick-capture).
- **A page of yours**: the first page you [pinned](#pinning-pages) that is not hidden. Without a pin it is Strength, then
  Meals, then Feed, the first of them that is not [hidden](#choosing-which-pages-show). A hidden Timeline gives its place
  to the next page the same way, and a place nothing is left for goes away.
- **Menu**, which opens the same menu as ☰.

The bar is not there while you are in a workout (`/strength/live`, `/strength/log`, `/strength/hold` and
`/strength/session/:id`), and a running test, the full-screen Timeline and the exercise picker hide it. Dialogs, sheets and
the open menu lie over it. The on-screen keyboard covers it. The pages are chosen by `bottomBarLinks` in
`apps/web/src/components/nav-links.ts`, and where the bar shows by `shouldShowBottomBar` in `apps/web/src/shell.ts`.

A page keeps clear of the bar by itself: the CSS property `--bottom-bar-height` (with the phone's safe area, where the
browser reports one) is set only while there is a bar, and the page content ends that far up. Something fixed to the
bottom of the screen adds it to its own `bottom`.

The Android app has [a bottom bar of its own](#the-bottom-bar-of-the-android-app), so its embedded pages never show this one.

### Quick capture

The sheet that **Add** opens, over whatever page you are on. A part with nothing to show is left out:

- **Running**: the [activity timers](activity-timers.md) running now, with Stop and Discard.
- **Start a timer**: the types on the [Activity timers cards](dashboard.md#activity-timers) of your Home dashboard, at most
  eight, without those that run. A tap does what the card does: it stops the card's other timers and starts the type, with
  its sounds if the card has a timer chosen for it, and a card with **Log with one tap** logs a moment. The sheet stays
  open and says what was logged, with a link to **Add details**.
- **Check-ins due**: how many [check-ins](check-ins.md) are due now. With one, the link goes straight to its form.
- **Meal**, **Strength**, **Journal** and **Check-in**, each to where you log it, without the pages you hid.
- **All options**, the Add page, unless you hid it.

It closes with ✕, Escape, a tap beside it, or any link in it.

## The bottom bar of the Android app

The app's bar has up to five places you choose, in your order, and **More** last, always.
Until you choose, they are **Home**, **Add**, **Feed** and **Sync**. Everything that is not on the bar is under More.

- **The app opens on the first place.** Put the Timeline or Goals first to start there. Home is a place like any other: take it
  off, and it is under More.
- **Choose them in Settings → Menu**, under **Bottom bar in the Android app**. In the app that is right after the question
  what you track, on the web at the end of the section. There is one row per place, **Tab 1** to **Tab 5**, and
  the last row stays empty until all five are taken. Every choice saves at once, and in the app the bar follows without leaving the page.
- **To swap two places**, choose in one row what another row has. **None** takes a place off the bar.
- **What can be chosen** is everything the More tab lists: Home, Add, Notifications, every page of the five sections (Admin only for
  admins), Settings, Help & support, the Audit log, and the app's own screens Sync, Live sensors and Account & server.
- **A [hidden page](#choosing-which-pages-show) does not show on the bar.** It keeps its place, marked "(hidden)" in the row, so
  showing the page again brings it back. A hidden page that is not chosen is not offered.
- **Use the usual tabs** goes back to Home, Add, Feed and Sync.
- **An older version of the app** always shows Home, Add, Feed and Sync. The settings page says so there, and still saves the choice.

The choice belongs to your account, so every phone you sign in on has the same bar. It is separate from the
[pinned pages](#pinning-pages), which are at the top of the menus, and the web's own
[bar at the bottom](#the-bar-at-the-bottom-of-a-narrow-screen) does not follow it. The unread count of
[notifications](notifications.md) is on More, or on Notifications when that is on the bar.

## Pinning pages

Up to six pages can be pinned to the top of the menu, right under Home and Add, so the ones you use every day are one
press away whatever sections are open. They show in the order you pinned them, each with its own icon: in the web
sidebar, in the collapsed sidebar (as icons that open the page directly), in the phone menu (☰), and in the
[Android app](../android-app.md#navigation) at the top of the More tab, under Notifications.

- **Pin and unpin in the sidebar** with the star at the right end of a link: ☆ pins the page, ★ unpins it. In a
  section the star shows when you point at the link or reach it with the keyboard, and always on a touch screen.
- **Or in Settings → Menu**, where each page has a star in front of its switch, and a line says how many are pinned.
  This is the place on a phone, whose menu has no stars. The app's embedded Settings page is the same one.
- **At six** the other stars cannot be pressed until one page is unpinned.
- **A pinned page also stays in its section.** Opening it does not open the section, so the menu does not move when
  you use a pin, and the pinned link is marked instead of the closed section. In an open section both links are marked.
- **A hidden page does not show pinned.** It keeps its pin, so showing the page again brings the pin back, and
  until then the pin counts towards the six. Its star in Settings → Menu takes it off.
- **What can be pinned** is every page of the five sections, Admin included, which only admins see: in Settings →
  Menu it has a star but no switch, as it is [never hidden](#pages-that-are-never-hidden). Home and Add are on top
  already, and the links at the bottom and the app-only pages cannot be pinned. All of them can be on
  [the app's bottom bar](#the-bottom-bar-of-the-android-app).

The icons are the links' `icon` in `packages/api-spec/src/menu.ts`, each different from the others. Inside an open section the links
show without them.

## Choosing which pages show

Settings → **Menu** has one switch per page in the menus, with a line on what the page is for, and a
star to [pin it](#pinning-pages). Turn
off the pages you never use and the menus get shorter: someone who only cares about sleep and meals
can hide the rest, and someone who uses everything keeps it all. Every switch saves at once, and
**Show all pages** turns them all back on.

### Choosing by what you track

At the top of the section, **What are you tracking?** sets the switches in one go. Pick one or more areas and press
**Tailor my menu**:

| Area                   | Pages                                               |
| ---------------------- | --------------------------------------------------- |
| Sleep and health       | Timeline, Chart, Analyze, Goals, Reports, Tests     |
| Strength and fitness   | Strength, Fitness, Training load                    |
| Running and endurance  | Training load, Routes, Segments, Places             |
| Nutrition              | Meals                                               |
| Journal and habits     | Journal, Check-ins, People, Reminders               |
| Screen time and media  | Screen time, Media                                  |
| Sharing and challenges | Feed, Dashboards, Challenges                        |
| Everything             | Every page; it cannot be combined with another area |

- **The pages of the areas you pick show**, also one you had hidden by hand. The pages of the other areas are hidden.
- **The basics stay**: Add, Timeline, Data, Chart, Analyze, Goals, Data sources, Activity types and Metric types are never
  hidden this way, though their own switches still hide them.
- **Pages in no area** (Rules, and the app's Audit log) stay as you have them, except that Everything shows them.
- **Without any pin**, the main page of each area is [pinned](#pinning-pages), at most four: Timeline, Strength, Routes,
  Meals, Journal, Screen time, Feed. Pins you have are left alone, and Everything pins nothing.

The areas follow the switches: one counts as picked when none of its pages, the basics aside, is hidden. New accounts
get the same question as the first step of the [Get started guide](dashboard.md#get-started-guide). The areas are
`FOCUS_AREAS` in `apps/web/src/components/menu-focus.ts`; what is saved is only `hidden_pages` and `pinned_pages`, so an
API client tailors the menu by setting those two.

### What hiding does

- **It removes the menu link, nothing else.** The page still opens from its address and from links
  on other pages, its data stays, syncs keep running, and the REST API and MCP tools are unchanged.
- **The menus that follow it:** the web sidebar (expanded and collapsed), the phone menu (☰), the
  [bar at the bottom](#the-bar-at-the-bottom-of-a-narrow-screen) with its Quick capture, and in
  the [Android app](../android-app.md#navigation) the More tab and [the bottom bar](#the-bottom-bar-of-the-android-app).
- **Sections go when they are empty.** Hiding Feed, Dashboards and Challenges removes the whole
  **Sharing** section, and so for any section whose pages are all hidden.
- **A section with one page left is that page's link.** Hide Feed and Challenges, and **Dashboards** stands in place of
  Sharing with its own icon and nothing to open first. If that page shows [pinned](#pinning-pages), it is not
  listed a second time. Settings → Menu keeps its groups. The rule is `menuEntries` in
  `apps/web/src/components/nav-links.ts`, and `moreEntries` in the app.
- **While the settings load** the full menu shows, never an empty one.

### Pages that are never hidden

Home (`/`), Settings (`/settings`), Help & support (`/help`), Notifications (`/notifications`) and
the admin pages (`/admin` and everything under it) always show, whatever the list says, and get no
switch. So do the app's More tab and its native screens Sync, Live sensors and Account & server, on the bottom bar or under More.
The list is `MENU_ALWAYS_SHOWN` in `packages/api-spec/src/menu.ts`, which the app reads as
`menuAlwaysShown`.

### Which pages get a switch

The switches come from the same lists the menus are built from (`menu.ts`), so a new menu page
gets a switch, and its one-line `description`, with no extra registry. They are grouped as the
menus show them: **Main** (Add), then **Log**, **Training**, **Explore**, **Sharing** and **Setup**,
plus **Only in the Android app** for the page that only the app's More tab lists (the audit log). Data sources is one switch, for the overview page; the single sources' pages are not in
the menu and get none.

## For API users

The setting is `hidden_pages` in the user settings: `GET /user/settings` returns it (an empty list
when nothing is hidden) and `PATCH /user/settings { "hidden_pages": ["/meals", "/strength"] }`
replaces it; `null` or `[]` shows every page again. `GET /user/settings/menu` returns only it, `pinned_pages`, `app_tabs` and
`is_admin`, which is what the Android app reads on every resume. The MCP tools `get_user_settings` and
`update_user_settings` carry the same field. Each entry is a menu path starting with `/`, at most 200
characters, and the list holds at most 200. When the list is saved, the server drops each path that
no menu offers a switch for any more (a page that left the menus, such as the per-source data-source
pages, or a never-hidden one) and any repeat, without refusing the update, so an older client that
still sends one is not turned away and a stale choice cannot linger with no switch to clear it. The
hideable paths are `HIDEABLE_MENU_PATHS` in `packages/api-spec/src/menu.ts`: the top links, the
section links and the app-only pages, less the never-hidden ones. A list stored before this rule is
cleaned at its next save; until then the clients ignore paths they do not know.

`pinned_pages` holds the pinned pages in the order they show, in the same responses and set the same way:
`PATCH /user/settings { "pinned_pages": ["/strength", "/meals"] }` replaces the list, and `null` or `[]`
unpins every page. It holds at most six paths (`MAX_PINNED_PAGES`), so a longer list is refused with 400. When it is saved, the server
drops repeats and each path that is not in `PINNABLE_MENU_PATHS`, the links of the menu's sections. The two lists do not
change each other: hiding a pinned page leaves its path in `pinned_pages`, and the clients leave it out.

`app_tabs` holds the places on the [Android app's bottom bar](#the-bottom-bar-of-the-android-app) before More, in order, in the same
responses and set the same way: `PATCH /user/settings { "app_tabs": ["/timeline", "/", "app:sync"] }` replaces the list. The app opens on the first. An entry is a menu path (`/` is Home) or
one of the app's own screens, `app:sync`, `app:live` and `app:account`. The list holds at most five (`MAX_APP_TABS`), so a longer
one is refused with 400. `[]` leaves only More, and `null` goes back to the usual places
(`DEFAULT_APP_TABS`), which is also what the answers carry until something is chosen. When it is saved, the server drops repeats and each entry that is
not in `APP_TAB_PATHS`. Hiding a page leaves it in `app_tabs`, as it does in `pinned_pages`.

The same response carries the read-only `is_admin`, whether you are an admin of the server; the
Android app shows the admin-only entries by it, as the web does by the login's own `is_admin`.
