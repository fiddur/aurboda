export interface TooltipLine {
  color?: string
  text: string
}

const colorDot = (color: string): HTMLSpanElement => {
  const dot = document.createElement('span')
  dot.style.color = color
  dot.textContent = '●'
  return dot
}

/** Series names can come from other users, so every value is added as text, never as markup. */
export const tooltipNodes = (dateLabel: string, lines: TooltipLine[]): Node[] => {
  const heading = document.createElement('strong')
  heading.textContent = dateLabel
  return [
    heading,
    ...lines.flatMap(({ color, text }) => [
      document.createElement('br'),
      ...(color === undefined ? [] : [colorDot(color), document.createTextNode(' ')]),
      document.createTextNode(text),
    ]),
  ]
}
