import type { ComponentChildren } from 'preact'

import { useEffect, useRef } from 'preact/hooks'

/** On a small screen the prompt can be longer than its window, and what went wrong must not go unseen below it. */
export function ErrorText({ way, children }: { way: string; children: ComponentChildren }) {
  const text = useRef<HTMLParagraphElement>(null)
  useEffect(() => text.current?.scrollIntoView?.({ block: 'nearest' }), [children])
  return (
    <p ref={text} class="confirm-dialog-error" role="alert" id={`confirm-dialog-${way}-error`}>
      {children}
    </p>
  )
}
