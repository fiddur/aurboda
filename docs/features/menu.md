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
screens at the bottom.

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
  already, and the links at the bottom and the app-only pages cannot be pinned.

The icons are the links' `icon` in `packages/api-spec/src/menu.ts`, each different from the others. Inside an open section the links
show without them.

## Choosing which pages show

Settings → **Menu** has one switch per page in the menus, with a line on what the page is for, and a
star to [pin it](#pinning-pages). Turn
off the pages you never use and the menus get shorter: someone who only cares about sleep and meals
can hide the rest, and someone who uses everything keeps it all. Every switch saves at once, and
**Show all pages** turns them all back on.

### What hiding does

- **It removes the menu link, nothing else.** The page still opens from its address and from links
  on other pages, its data stays, syncs keep running, and the REST API and MCP tools are unchanged.
- **The menus that follow it:** the web sidebar (expanded and collapsed), the phone menu (☰), and in
  the [Android app](../android-app.md#navigation) the More tab and the bottom bar.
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
switch. So do the app's native screens: Live sensors, Account & server, and the Sync and More tabs.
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
replaces it; `null` or `[]` shows every page again. `GET /user/settings/menu` returns only it, `pinned_pages` and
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

The same response carries the read-only `is_admin`, whether you are an admin of the server; the
Android app shows the admin-only entries by it, as the web does by the login's own `is_admin`.
