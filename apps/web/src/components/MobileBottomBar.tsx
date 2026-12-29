import type { ComponentChildren } from 'preact'

import { ErrorBoundary, useLocation } from 'preact-iso'
import { useState } from 'preact/hooks'

import { isEmbedded } from '../embed'
import { lazyPage } from '../lazyPage'
import { shouldShowBottomBar } from '../shell'
import { auth } from '../state/auth'
import { bottomBarLinks, isLinkActive, NAV_TOP_LINKS, type NavLink } from './nav-links'
import { navDrawerOpen, toggleNavDrawer } from './navDrawer'
import { useMenuSettings } from './useMenuSettings'
import './MobileBottomBar.scss'

const QuickCapture = lazyPage(() => import('./QuickCapture'), 'QuickCapture')

const [HOME_LINK] = NAV_TOP_LINKS

const BarIcon = ({ children }: { children: ComponentChildren }) => (
  <span class="bottom-bar-icon" aria-hidden="true">
    {children}
  </span>
)

const PageSlot = ({ link, url }: { link: NavLink; url: string }) => (
  <a
    class="bottom-bar-slot"
    href={link.href}
    aria-current={isLinkActive(link.href, url) ? 'page' : undefined}
  >
    <BarIcon>{link.icon}</BarIcon>
    <span class="bottom-bar-label">{link.label}</span>
  </a>
)

function BottomBar({ url }: { url: string }) {
  const { hidden, loading, pinned } = useMenuSettings()
  const [capturing, setCapturing] = useState(false)
  const [left, right] = bottomBarLinks(pinned, hidden, !!auth.value.is_admin)

  // Until the settings are in, a page's slot is kept but empty: it could still turn into another page under the thumb.
  const slot = (link: NavLink | undefined) => {
    if (loading) return <span class="bottom-bar-slot" />
    return link && <PageSlot link={link} url={url} />
  }

  return (
    <>
      <nav class="bottom-bar" aria-label="Quick navigation">
        <PageSlot link={HOME_LINK} url={url} />
        {slot(left)}
        <button
          type="button"
          class="bottom-bar-slot bottom-bar-add"
          aria-haspopup="dialog"
          aria-expanded={capturing}
          onClick={() => setCapturing(true)}
        >
          <BarIcon>+</BarIcon>
          <span class="bottom-bar-label">Add</span>
        </button>
        {slot(right)}
        <button
          type="button"
          class="bottom-bar-slot"
          aria-expanded={navDrawerOpen.value}
          onClick={toggleNavDrawer}
        >
          <BarIcon>☰</BarIcon>
          <span class="bottom-bar-label">Menu</span>
        </button>
      </nav>
      <ErrorBoundary>{capturing && <QuickCapture onClose={() => setCapturing(false)} />}</ErrorBoundary>
    </>
  )
}

/** The bar at the bottom of a narrow screen; the stylesheet hides it on a wide one, and the Android app has its own. */
export function MobileBottomBar() {
  const { path, url } = useLocation()
  if (isEmbedded() || !shouldShowBottomBar(path, Boolean(auth.value.token))) return null
  return <BottomBar url={url} />
}
