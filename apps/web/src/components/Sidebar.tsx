import { useLocation } from 'preact-iso'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

import { auth, ensureStatusLoaded, logout, signupMode } from '../state/auth'
import { headerAuthHrefs } from '../utils/oidc'
import { customizeMenuLabel } from './menu-settings'
import {
  CUSTOMIZE_MENU_LINK,
  HELP_LINK,
  isLinkActive,
  marksSection,
  type MenuEntry,
  menuEntries,
  NAV_TOP_LINKS,
  type NavLink,
  type NavSection,
  type NavSectionId,
  pinnedLinks,
  SETTINGS_LINK,
  togglePinnedPage,
  visibleLinks,
  visibleSections,
} from './nav-links'
import { NotificationBellDropdown } from './NotificationBell'
import { PinButton } from './PinButton'
import { useMenuSettings, useSaveMenuSettings } from './useMenuSettings'
import { useOpenSections } from './useOpenSections'
import './Sidebar.css'

const COLLAPSED_KEY = 'sidebar-collapsed'
const FLYOUT_LEFT = 60
const FLYOUT_MARGIN = 8

interface Flyout {
  id: NavSectionId
  top: number
}

const readCollapsed = (): boolean => {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

function SidebarLink(props: {
  href: string
  label: string
  icon?: string
  active: boolean
  collapsed: boolean
  quiet?: boolean
  onClick?: (e: Event) => void
}) {
  return (
    <a
      href={props.href}
      class={`sidebar-link${props.active ? ' active' : ''}${props.quiet ? ' quiet' : ''}`}
      title={props.collapsed ? props.label : undefined}
      onClick={props.onClick}
    >
      {props.icon && <span class="sidebar-icon">{props.icon}</span>}
      <span class="sidebar-label">{props.label}</span>
    </a>
  )
}

interface Pins {
  /** The paths in the setting, the ones that do not show included. */
  paths: readonly string[]
  links: readonly NavLink[]
  loaded: boolean
  toggle: (path: string) => void
}

function PinnableLink(props: { link: NavLink; icon?: string; url: string; pins: Pins }) {
  const { link, pins } = props
  return (
    <div class="sidebar-row">
      <SidebarLink
        href={link.href}
        label={link.label}
        icon={props.icon}
        active={isLinkActive(link.href, props.url)}
        collapsed={false}
      />
      <PinButton
        path={link.href}
        label={link.label}
        pinned={pins.paths}
        loaded={pins.loaded}
        onToggle={pins.toggle}
      />
    </div>
  )
}

function PinnedBlock(props: { url: string; collapsed: boolean; pins: Pins }) {
  const { url, pins } = props
  if (pins.links.length === 0) return null
  return (
    <div class="sidebar-pinned" role="group" aria-label="Pinned pages">
      {pins.links.map((link) =>
        props.collapsed ? (
          <SidebarLink
            key={link.href}
            href={link.href}
            label={link.label}
            icon={link.icon}
            active={isLinkActive(link.href, url)}
            collapsed
          />
        ) : (
          <PinnableLink key={link.href} link={link} icon={link.icon} url={url} pins={pins} />
        ),
      )}
    </div>
  )
}

function ExpandedSection(props: {
  section: NavSection
  pins: Pins
  url: string
  open: boolean
  onToggle: () => void
}) {
  const { section, pins, url, open } = props
  const containerId = `sidebar-section-${section.id}`
  return (
    <>
      <button
        class={`sidebar-section-btn${!open && marksSection(section, pins.links, url) ? ' active' : ''}`}
        onClick={props.onToggle}
        type="button"
        aria-expanded={open}
        aria-controls={containerId}
      >
        <span class="sidebar-icon">{section.icon}</span>
        <span class="sidebar-label">{section.label}</span>
        <span class="sidebar-section-arrow">{open ? '▴' : '▾'}</span>
      </button>
      <div class="sidebar-sub-links" id={containerId} hidden={!open}>
        {section.links.map((link) => (
          <PinnableLink key={link.href} link={link} url={url} pins={pins} />
        ))}
      </div>
    </>
  )
}

function SectionFlyout(props: { section: NavSection; top: number; url: string; onClose: () => void }) {
  const { section, url } = props
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const maxTop = window.innerHeight - el.offsetHeight - FLYOUT_MARGIN
    el.style.top = `${Math.max(FLYOUT_MARGIN, Math.min(props.top, maxTop))}px`
  }, [props.top, section.id])

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null
      if (ref.current?.contains(target) || target?.closest('[data-flyout-trigger]')) return
      props.onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [props.onClose])

  return (
    <div
      ref={ref}
      id="sidebar-flyout"
      class="sidebar-flyout"
      style={{ left: `${FLYOUT_LEFT}px`, top: `${props.top}px` }}
    >
      <div class="sidebar-flyout-title">{section.label}</div>
      {section.links.map((link) => (
        <a
          key={link.href}
          href={link.href}
          class={`sidebar-flyout-link${isLinkActive(link.href, url) ? ' active' : ''}`}
          onClick={props.onClose}
        >
          {link.label}
        </a>
      ))}
    </div>
  )
}

function CollapsedSections(props: { entries: MenuEntry[]; pinned: readonly NavLink[]; url: string }) {
  const { entries, url } = props
  const [flyout, setFlyout] = useState<Flyout | null>(null)
  const close = useRef(() => setFlyout(null)).current

  useEffect(close, [url])

  const toggle = (id: NavSectionId) => (e: MouseEvent) => {
    const top = (e.currentTarget as HTMLElement).getBoundingClientRect().top
    setFlyout((current) => (current?.id === id ? null : { id, top }))
  }

  const shown = entries.find((e) => e.kind === 'section' && e.section.id === flyout?.id)

  return (
    <>
      {entries.map((entry) => {
        if (entry.kind === 'link') {
          const { link } = entry
          return (
            <SidebarLink
              key={link.href}
              href={link.href}
              label={link.label}
              icon={link.icon}
              active={isLinkActive(link.href, url)}
              collapsed
            />
          )
        }
        const { section } = entry
        return (
          <button
            key={section.id}
            class={`sidebar-section-btn${marksSection(section, props.pinned, url) ? ' active' : ''}`}
            onClick={toggle(section.id)}
            title={section.label}
            type="button"
            data-flyout-trigger
            aria-expanded={flyout?.id === section.id}
            aria-controls={flyout?.id === section.id ? 'sidebar-flyout' : undefined}
          >
            <span class="sidebar-icon">{section.icon}</span>
            <span class="sidebar-label">{section.label}</span>
          </button>
        )
      })}
      {flyout && shown?.kind === 'section' && (
        <SectionFlyout section={shown.section} top={flyout.top} url={url} onClose={close} />
      )}
    </>
  )
}

function LoggedInNav(props: { url: string; collapsed: boolean }) {
  const { url, collapsed } = props
  const { hidden, loaded, loading, pinned } = useMenuSettings()
  const [saveFailed, setSaveFailed] = useState(false)
  const save = useSaveMenuSettings({
    onError: () => setSaveFailed(true),
    onSaved: () => setSaveFailed(false),
  })
  const isAdmin = !!auth.value.is_admin
  const pins: Pins = {
    links: pinnedLinks(pinned, hidden, isAdmin),
    loaded,
    paths: pinned,
    toggle: (path) => save({ pinned_pages: togglePinnedPage(pinned, path) }),
  }
  const { open, toggle } = useOpenSections(url, { loading, pinned: pins.links })
  const entries = menuEntries(visibleSections(hidden, isAdmin), pins.links)

  return (
    <>
      {visibleLinks(NAV_TOP_LINKS, hidden).map((link) => (
        <SidebarLink
          key={link.href}
          href={link.href}
          label={link.label}
          icon={link.icon}
          active={isLinkActive(link.href, url)}
          collapsed={collapsed}
        />
      ))}
      <PinnedBlock url={url} collapsed={collapsed} pins={pins} />
      {saveFailed && !collapsed && (
        <p class="sidebar-pin-error" role="alert">
          Could not save your pinned pages.
        </p>
      )}
      {collapsed ? (
        <CollapsedSections entries={entries} pinned={pins.links} url={url} />
      ) : (
        entries.map((entry) =>
          entry.kind === 'link' ? (
            <PinnableLink
              key={entry.link.href}
              link={entry.link}
              icon={entry.link.icon}
              url={url}
              pins={pins}
            />
          ) : (
            <ExpandedSection
              key={entry.section.id}
              section={entry.section}
              pins={pins}
              url={url}
              open={open.includes(entry.section.id)}
              onToggle={() => toggle(entry.section.id)}
            />
          ),
        )
      )}
      <SidebarLink
        href={CUSTOMIZE_MENU_LINK.href}
        label={customizeMenuLabel(hidden)}
        icon={CUSTOMIZE_MENU_LINK.icon}
        active={false}
        collapsed={collapsed}
        quiet
      />
    </>
  )
}

function LoggedOutNav(props: { url: string; collapsed: boolean }) {
  const { url, collapsed } = props
  const { query } = useLocation()
  const hrefs = headerAuthHrefs(query.next)
  return (
    <>
      <SidebarLink
        href={hrefs.login}
        label="Login"
        icon="🔑"
        active={url === '/login'}
        collapsed={collapsed}
      />
      {signupMode.value === 'open' && (
        <SidebarLink
          href={hrefs.signup}
          label="Sign up"
          icon="✨"
          active={url === '/signup'}
          collapsed={collapsed}
        />
      )}
    </>
  )
}

function SidebarFooter(props: { url: string; collapsed: boolean }) {
  const { url, collapsed } = props
  const handleLogout = (e: Event) => {
    e.preventDefault()
    logout()
  }
  return (
    <div class="sidebar-footer">
      <SidebarLink
        href={HELP_LINK.href}
        label={HELP_LINK.label}
        icon={HELP_LINK.icon}
        active={isLinkActive(HELP_LINK.href, url)}
        collapsed={collapsed}
      />
      <a
        href={SETTINGS_LINK.href}
        class={`sidebar-link${isLinkActive(SETTINGS_LINK.href, url) ? ' active' : ''}`}
        title={collapsed ? `${SETTINGS_LINK.label} (${auth.value.user})` : undefined}
      >
        <span class="sidebar-icon">{SETTINGS_LINK.icon}</span>
        <span class="sidebar-label">{SETTINGS_LINK.label}</span>
        <span class="sidebar-user">{auth.value.user}</span>
      </a>
      <SidebarLink
        href="#"
        label="Log out"
        icon="🚪"
        active={false}
        collapsed={collapsed}
        onClick={handleLogout}
      />
    </div>
  )
}

export function Sidebar() {
  const { url } = useLocation()
  const isLoggedIn = auth.value.token

  useEffect(() => {
    if (!isLoggedIn) ensureStatusLoaded()
  }, [isLoggedIn])

  const [collapsed, setCollapsed] = useState(readCollapsed)

  const toggleCollapsed = () => {
    const next = !collapsed
    setCollapsed(next)
    try {
      localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0')
    } catch {}
    setTimeout(() => window.dispatchEvent(new Event('resize')), 220)
  }

  return (
    <aside class={`sidebar${collapsed ? ' collapsed' : ''}`}>
      <div class="sidebar-header">
        <a href="/" class="sidebar-brand">
          Aurboda
        </a>
        {isLoggedIn && <NotificationBellDropdown />}
        <button
          class="sidebar-toggle"
          onClick={toggleCollapsed}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          type="button"
        >
          {collapsed ? '▶' : '◀'}
        </button>
      </div>

      <nav class="sidebar-nav">
        {isLoggedIn ? (
          <LoggedInNav url={url} collapsed={collapsed} />
        ) : (
          <LoggedOutNav url={url} collapsed={collapsed} />
        )}
      </nav>

      {isLoggedIn && <SidebarFooter url={url} collapsed={collapsed} />}
    </aside>
  )
}
