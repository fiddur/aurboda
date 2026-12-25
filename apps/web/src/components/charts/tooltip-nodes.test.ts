// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'

import { type TooltipLine, tooltipNodes } from './tooltip-nodes'

const render = (dateLabel: string, lines: TooltipLine[]): HTMLDivElement => {
  const box = document.createElement('div')
  box.replaceChildren(...tooltipNodes(dateLabel, lines))
  return box
}

describe('tooltipNodes', () => {
  it('lists a bold date and one line per entry, with a coloured dot where there is a colour', () => {
    const box = render('1 Jan', [{ color: 'rgb(1, 2, 3)', text: 'Run: 1.0' }, { text: 'Total: 1.0' }])
    expect(box.querySelector('strong')?.textContent).toBe('1 Jan')
    expect(box.querySelectorAll('br')).toHaveLength(2)
    expect(box.querySelectorAll('span')).toHaveLength(1)
    expect(box.querySelector('span')?.style.color).toBe('rgb(1, 2, 3)')
    expect(box.textContent).toBe('1 Jan● Run: 1.0Total: 1.0')
  })

  it('keeps markup in a name as text', () => {
    const name = '<img src=x onerror=alert(1)>'
    const box = render(name, [{ color: 'red', text: `${name}: 1.0` }])
    expect(box.querySelector('img')).toBeNull()
    expect(box.textContent).toBe(`${name}● ${name}: 1.0`)
  })

  it('does not let a colour add markup or other style properties', () => {
    const box = render('1 Jan', [
      { color: 'red;background:url(x)', text: 'a' },
      { color: '"><img src=x>', text: 'b' },
    ])
    expect(box.querySelector('img')).toBeNull()
    expect([...box.querySelectorAll('span')].map((s) => s.style.background)).toEqual(['', ''])
  })
})
