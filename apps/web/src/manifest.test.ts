import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const webRoot = new URL('../', import.meta.url)
const index = readFileSync(new URL('index.html', webRoot), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('public/manifest.webmanifest', webRoot), 'utf8'))

describe('manifest.webmanifest', () => {
  it('is linked from the page, whose theme colour it has', () => {
    expect(index).toContain('<link rel="manifest" href="/manifest.webmanifest" />')
    const [, themeColor] = index.match(/name="theme-color" content="([^"]+)"/) ?? []
    expect(manifest).toMatchObject({ background_color: themeColor, theme_color: themeColor })
  })

  it('sends a shared page to /meals/share', () => {
    expect(manifest.share_target).toEqual({
      action: '/meals/share',
      method: 'GET',
      params: { text: 'text', title: 'title', url: 'url' },
    })
  })

  it('has icons that exist', () => {
    const icons: { sizes: string; src: string }[] = manifest.icons
    expect(icons.map(({ sizes }) => sizes)).toEqual(['192x192', '512x512'])
    for (const { src } of icons) expect(existsSync(new URL(`public${src}`, webRoot)), src).toBe(true)
  })
})
