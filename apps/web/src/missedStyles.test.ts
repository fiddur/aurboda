// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import { loadMissedStyles, watchStyles } from './missedStyles'

const sheets = () => [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
const add = (href: string) => {
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = href
  document.head.append(link)
  return link
}
const fail = (link: HTMLLinkElement) => link.dispatchEvent(new Event('error'))

beforeAll(watchStyles)
afterEach(() => document.head.replaceChildren())

describe('loadMissedStyles', () => {
  it('asks again, in the same place, for the app’s own style sheets that did not come', async () => {
    const [first, failed, onItsWay, foreign] = [
      add('/a.css'),
      add('/b.css'),
      add('/c.css'),
      add('https://elsewhere.test/e.css'),
    ]
    fail(failed)
    fail(foreign)
    let done = false
    const loading = loadMissedStyles().then(() => (done = true))
    const now = sheets()
    expect(now.map((link) => new URL(link.href).pathname)).toEqual(['/a.css', '/b.css', '/c.css', '/e.css'])
    expect([now[0], now[2], now[3]]).toEqual([first, onItsWay, foreign])
    expect(now[1]).not.toBe(failed)
    await Promise.resolve()
    expect(done).toBe(false)
    now[1].dispatchEvent(new Event('load'))
    await loading

    await loadMissedStyles()
    expect(sheets()[1]).toBe(now[1])
  })

  it('rejects when one still does not come, and asks for it the next time', async () => {
    fail(add('/b.css'))
    const loading = loadMissedStyles()
    fail(sheets()[0])
    await expect(loading).rejects.toThrow('/b.css')
    const again = loadMissedStyles()
    sheets()[0].dispatchEvent(new Event('load'))
    await again
  })
})
