/** Room for the heading and the first controls: with less of a section in sight, it still seems missing. */
const MIN_VISIBLE_PX = 160

/** Whether the start of `rect`, as `getBoundingClientRect` gives it, is out of sight in the viewport. */
export const needsScrollIntoView = (rect: { top: number }, viewport: { height: number }): boolean =>
  rect.top < 0 || rect.top > viewport.height - MIN_VISIBLE_PX
