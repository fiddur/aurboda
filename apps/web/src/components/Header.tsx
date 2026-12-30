import type { ComponentChildren } from 'preact'

import { useLocation } from 'preact-iso'
import { useCallback, useEffect, useState } from 'preact/hooks'

import { auth, ensureStatusLoaded, logout, signupMode } from '../state/auth'
import { canGoBackInApp } from '../utils/inAppHistory'
import { headerAuthHrefs } from '../utils/oidc'
import { pageParentOf, pageTitleOf } from '../utils/pageTitle'
import { claimClick, isPlainLeftClick } from '../utils/plainClick'
import { customizeMenuLabel } from './menu-settings'
import {
  CUSTOMIZE_MENU_LINK,
  HELP_LINK,
  isLinkActive,
  marksSection,
  menuEntries,
  NAV_TOP_LINKS,
  type NavLink,
  type NavSection,
  pageTitleForPath,
  parentPathFor,
  pinnedLinks,
  SETTINGS_LINK,
  visibleLinks,
  visibleSections,
} from './nav-links'
import { NotificationBellLink } from './NotificationBell'
import { useMenuSettings } from './useMenuSettings'
import { useOpenSections } from './useOpenSections'

const DrawerIcon = (props: { children: ComponentChildren }) => (
  <span class="drawer-icon">{props.children}</span>
)

const DrawerIconLink = (props: { link: NavLink; url: string; onNavigate: () => void }) => (
  <a
    href={props.link.href}
    class={isLinkActive(props.link.href, props.url) ? 'active' : undefined}
    onClick={props.onNavigate}
  >
    <DrawerIcon>{props.link.icon}</DrawerIcon>
    {props.link.label}
  </a>
)

function DrawerSection(props: {
  section: NavSection
  pinned: readonly NavLink[]
  url: string
  open: boolean
  onToggle: () => void
  onNavigate: () => void
}) {
  const { section, url, open } = props
  const containerId = `drawer-section-${section.id}`
  return (
    <>
      <button
        class={`drawer-section-toggle${!open && marksSection(section, props.pinned, url) ? ' active' : ''}`}
        onClick={props.onToggle}
        type="button"
        aria-expanded={open}
        aria-controls={containerId}
      >
        <DrawerIcon>{section.icon}</DrawerIcon>
        {section.label}
        <span class="dropdown-arrow">{open ? '▴' : '▾'}</span>
      </button>
      <div class="drawer-sub-links" id={containerId} hidden={!open}>
        {section.links.map((link) => (
          <a
            key={link.href}
            href={link.href}
            class={`drawer-sub-link${isLinkActive(link.href, url) ? ' active' : ''}`}
            onClick={props.onNavigate}
          >
            {link.label}
          </a>
        ))}
      </div>
    </>
  )
}

function DrawerMenu(props: { url: string; onNavigate: () => void }) {
  const { url, onNavigate } = props
  const { hidden, loading, pinned: pinnedPaths } = useMenuSettings()
  const isAdmin = !!auth.value.is_admin
  const pinned = pinnedLinks(pinnedPaths, hidden, isAdmin)
  const { open, toggle } = useOpenSections(url, { loading, pinned })
  const entries = menuEntries(visibleSections(hidden, isAdmin), pinned)

  const handleLogout = (e: Event) => {
    e.preventDefault()
    logout()
  }

  return (
    <>
      {visibleLinks(NAV_TOP_LINKS, hidden).map((link) => (
        <DrawerIconLink key={link.href} link={link} url={url} onNavigate={onNavigate} />
      ))}
      {pinned.length > 0 && (
        <div class="drawer-pinned" role="group" aria-label="Pinned pages">
          {pinned.map((link) => (
            <DrawerIconLink key={link.href} link={link} url={url} onNavigate={onNavigate} />
          ))}
        </div>
      )}
      {entries.map((entry) =>
        entry.kind === 'link' ? (
          <DrawerIconLink key={entry.link.href} link={entry.link} url={url} onNavigate={onNavigate} />
        ) : (
          <DrawerSection
            key={entry.section.id}
            section={entry.section}
            pinned={pinned}
            url={url}
            open={open.includes(entry.section.id)}
            onToggle={() => toggle(entry.section.id)}
            onNavigate={onNavigate}
          />
        ),
      )}
      <a href={CUSTOMIZE_MENU_LINK.href} class="drawer-customize" onClick={onNavigate}>
        <DrawerIcon>{CUSTOMIZE_MENU_LINK.icon}</DrawerIcon>
        {customizeMenuLabel(hidden)}
      </a>
      <div class="drawer-spacer" />
      <DrawerIconLink link={HELP_LINK} url={url} onNavigate={onNavigate} />
      <a
        href={SETTINGS_LINK.href}
        class={isLinkActive(SETTINGS_LINK.href, url) ? 'active' : undefined}
        onClick={onNavigate}
      >
        <DrawerIcon>{SETTINGS_LINK.icon}</DrawerIcon>
        {SETTINGS_LINK.label}
        <span class="drawer-user">{auth.value.user}</span>
      </a>
      <a href="#" onClick={handleLogout} class="logout-link">
        <DrawerIcon>🚪</DrawerIcon>
        Log out
      </a>
    </>
  )
}

const parentOf = (path: string, url: string): string | null =>
  pageParentOf(path) ?? parentPathFor(url, auth.value.user)

/** The parent takes the page's place in the history: as a new entry, its own Back would return to the page. */
const goBack = (parent: string, route: ReturnType<typeof useLocation>['route']) => (e: MouseEvent) => {
  if (!isPlainLeftClick(e)) return
  claimClick(e)
  if (canGoBackInApp()) {
    history.back()
    return
  }
  route(parent, true)
  window.scrollTo(0, 0)
}

const BackLink = ({ parent }: { parent: string }) => (
  <a href={parent} class="nav-mobile-back" aria-label="Back" onClick={goBack(parent, useLocation().route)}>
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M19 12H5M12 19l-7-7 7-7" />
    </svg>
  </a>
)

export function Header() {
  const { path, url, query } = useLocation()
  const parent = parentOf(path, url)
  const isLoggedIn = auth.value.token
  const authHrefs = headerAuthHrefs(query.next)
  const canSignup = signupMode.value === 'open'

  const [drawerOpen, setDrawerOpen] = useState(false)

  const toggleDrawer = useCallback(() => setDrawerOpen((v) => !v), [])
  const closeDrawer = useCallback(() => setDrawerOpen(false), [])

  useEffect(() => {
    if (!drawerOpen) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false)
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [drawerOpen])

  useEffect(() => {
    setDrawerOpen(false)
  }, [url])

  useEffect(() => {
    if (!isLoggedIn) ensureStatusLoaded()
  }, [isLoggedIn])

  return (
    <header class="app-header">
      <nav class="nav-mobile">
        {parent && <BackLink parent={parent} />}
        <button
          class="hamburger-btn"
          onClick={toggleDrawer}
          aria-label="Open navigation menu"
          aria-expanded={drawerOpen}
          type="button"
        >
          ☰
        </button>
        {!parent && (
          <a href="/" class="nav-mobile-brand" aria-label="Aurboda home">
            <img src="/logo.svg" alt="" width={28} height={28} />
          </a>
        )}
        <span class="nav-mobile-title">{pageTitleOf(path) ?? pageTitleForPath(url)}</span>
        <span class="spacer" />
        {isLoggedIn && <NotificationBellLink />}
        {!isLoggedIn && canSignup && (
          <a href={authHrefs.signup} class={`nav-mobile-home${url === '/signup' ? ' active' : ''}`}>
            Sign up
          </a>
        )}
      </nav>

      {drawerOpen && <div class="drawer-backdrop" onClick={closeDrawer} />}

      <nav class={`nav-drawer${drawerOpen ? ' open' : ''}`} aria-hidden={!drawerOpen}>
        <div class="drawer-header">
          <span class="drawer-title">Menu</span>
          <button class="drawer-close-btn" onClick={closeDrawer} aria-label="Close menu" type="button">
            ✕
          </button>
        </div>
        {isLoggedIn ? (
          <DrawerMenu url={url} onNavigate={closeDrawer} />
        ) : (
          <>
            <a href={authHrefs.login} class={url === '/login' ? 'active' : undefined} onClick={closeDrawer}>
              Login
            </a>
            {canSignup && (
              <a
                href={authHrefs.signup}
                class={url === '/signup' ? 'active' : undefined}
                onClick={closeDrawer}
              >
                Sign up
              </a>
            )}
            <a
              href={HELP_LINK.href}
              class={url === HELP_LINK.href ? 'active' : undefined}
              onClick={closeDrawer}
            >
              {HELP_LINK.label}
            </a>
          </>
        )}
      </nav>
    </header>
  )
}
