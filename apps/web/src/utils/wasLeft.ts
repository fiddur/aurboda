/**
 * Whether a `blur` means that the person left the field, for a field that saves then. A window that
 * loses the focus and the "Confirm it's you" prompt blur a field too, and give it the focus back.
 */
export const wasLeft = ({ target, relatedTarget }: FocusEvent): boolean =>
  target !== document.activeElement &&
  !(relatedTarget instanceof Element && relatedTarget.closest('.confirm-dialog'))
