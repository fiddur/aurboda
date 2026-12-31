import type { ComponentChildren } from 'preact'

import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'

import { pageRenewal } from '../state/kept'
import { holdScroll } from '../utils/holdScroll'

/** What a click changes in a form without an `input` or `change` event. */
const CHANGED_BY_CLICK = '[aria-checked], [aria-pressed], form button'

const ACTS = ['click', 'input']

const onClick = (event: MouseEvent) => {
  if (event.target instanceof Element && event.target.closest(CHANGED_BY_CLICK)) pageRenewal.changed()
}

/** The page itself, mounted anew where it stood when `pageRenewal` says so. */
export const PageMain = ({ children, path }: { children: ComponentChildren; path: string }) => {
  const round = pageRenewal.round.value
  const main = useRef<HTMLElement>(null)
  const mounted = useRef(round)
  const top = useRef({ main: 0, page: 0 })
  // Read before the page that is shown goes.
  if (mounted.current !== round) {
    top.current = { main: main.current?.scrollTop ?? 0, page: document.scrollingElement?.scrollTop ?? 0 }
  }

  useLayoutEffect(() => pageRenewal.opened(), [path])
  useLayoutEffect(() => {
    if (mounted.current === round) return
    mounted.current = round
    const page = document.scrollingElement
    return holdScroll([
      ...(main.current ? [{ element: main.current, top: top.current.main }] : []),
      ...(page ? [{ element: page, top: top.current.page }] : []),
    ])
  }, [round, path])

  useEffect(() => {
    for (const type of ACTS) document.addEventListener(type, pageRenewal.acted, true)
    return () => {
      for (const type of ACTS) document.removeEventListener(type, pageRenewal.acted, true)
    }
  }, [])

  /** A browser may say that a field was left as it goes with the page, and fields save when they are left. */
  const onFocusOut = (event: FocusEvent) => {
    if (pageRenewal.round.value !== round) event.stopPropagation()
  }

  return (
    <main
      key={round}
      ref={main}
      onChangeCapture={pageRenewal.changed}
      onClickCapture={onClick}
      onFocusOutCapture={onFocusOut}
      onInputCapture={pageRenewal.changed}
    >
      {children}
    </main>
  )
}
