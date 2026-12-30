import type { ComponentChildren, ComponentType } from 'preact'

import { useLocation } from 'preact-iso'
import { useEffect, useRef, useState } from 'preact/hooks'

import { isEmbedded } from '../embed'
import { mayLeave } from '../leaveGuard'
import { shouldShowBottomBar } from '../shell'
import { auth } from '../state/auth'
import { bottomBarLinks, isLinkActive, NAV_TOP_LINKS, type NavLink } from './nav-links'
import { navDrawerOpen, toggleNavDrawer } from './navDrawer'
import { useMenuSettings } from './useMenuSettings'
import './MobileBottomBar.scss'

/** Not `lazyPage`: that reloads when a deploy took the chunk away, and here a page with a form may be open. */
const loadQuickCapture = () => import('./QuickCapture').then((module) => module.QuickCapture)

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
  const { route } = useLocation()
  const [QuickCapture, setQuickCapture] = useState<ComponentType<{ onClose: () => void }> | null>(null)
  const [left, right] = bottomBarLinks(pinned, hidden, !!auth.value.is_admin)

  // Fetched ahead, so that Add also opens without a connection; a tap tries once more when that failed.
  const fetched = useRef<ReturnType<typeof loadQuickCapture> | null>(null)
  useEffect(() => {
    fetched.current = loadQuickCapture()
    fetched.current.catch(() => undefined)
  }, [])

  const capture = () =>
    (fetched.current?.catch(loadQuickCapture) ?? loadQuickCapture()).then(
      (sheet) => setQuickCapture(() => sheet),
      () => mayLeave() && route('/add'),
    )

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
          aria-expanded={QuickCapture !== null}
          onClick={() => void capture()}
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
      {QuickCapture && <QuickCapture onClose={() => setQuickCapture(null)} />}
    </>
  )
}

/** The bar at the bottom of a narrow screen; the stylesheet hides it on a wide one, and the Android app has its own. */
export function MobileBottomBar() {
  const { path, url } = useLocation()
  if (isEmbedded() || !shouldShowBottomBar(path, Boolean(auth.value.token))) return null
  // Anew for another account: the open sheet says what the first one just logged.
  return <BottomBar key={auth.value.user} url={url} />
}
