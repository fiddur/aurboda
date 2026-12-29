/** Whether the top of `rect`, as `getBoundingClientRect` gives it, is outside the viewport. */
export const needsScrollIntoView = (rect: { top: number }, viewport: { height: number }): boolean =>
  rect.top < 0 || rect.top >= viewport.height
