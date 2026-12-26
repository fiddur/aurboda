import { describe, expect, it } from 'vitest'

import { linkCardPicture, linkCardSite } from './link-card'

describe('linkCardSite', () => {
  it('is the site name when the page gives one', () => {
    expect(linkCardSite({ site_name: 'Bakery', url: 'https://www.site.example/r' })).toBe('Bakery')
  })

  it('is the host without www. otherwise', () => {
    expect(linkCardSite({ site_name: null, url: 'https://www.site.example/r' })).toBe('site.example')
    expect(linkCardSite({ site_name: '', url: 'https://wwwhat.example:8443/r' })).toBe('wwwhat.example:8443')
  })
})

describe('linkCardPicture', () => {
  it('is null without a picture', () => {
    expect(linkCardPicture({ image_height: null, image_url: null, image_width: null })).toBeNull()
  })

  it('carries the size only when it is known', () => {
    const image_url = 'https://site.example/a.jpg'
    expect(linkCardPicture({ image_height: 630, image_url, image_width: 1200 })).toEqual({
      height: 630,
      src: image_url,
      width: 1200,
    })
    expect(linkCardPicture({ image_height: null, image_url, image_width: null })).toEqual({ src: image_url })
  })
})
