// @vitest-environment jsdom
import type { LinkCard as LinkCardData } from '@aurboda/api-spec'

import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { describe, expect, it } from 'vitest'

import { LinkCard } from './LinkCard'

const card: LinkCardData = {
  description: 'Chewy almond cake',
  image_height: 630,
  image_url: 'https://site.example/cake.jpg',
  image_width: 1200,
  site_name: 'Bakery',
  title: 'Almond <b>cake</b>',
  url: 'https://site.example/cake',
}

const shown = (overrides: Partial<LinkCardData> = {}): HTMLAnchorElement => {
  const box = document.createElement('div')
  act(() => render(h(LinkCard, { card: { ...card, ...overrides } }), box))
  return box.firstElementChild as HTMLAnchorElement
}

describe('LinkCard', () => {
  it('is one real link to the page, with its text as plain text', () => {
    const link = shown()
    expect(link.tagName).toBe('A')
    expect(link.getAttribute('href')).toBe('https://site.example/cake')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer nofollow')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.querySelector('.link-card-title')?.textContent).toBe('Almond <b>cake</b>')
    expect(link.textContent).toBe('BakeryAlmond <b>cake</b>Chewy almond cake')
  })

  it('shows the picture without telling its site which page asked', () => {
    const img = shown().querySelector('img')
    expect(img?.getAttribute('src')).toBe('https://site.example/cake.jpg')
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(img?.getAttribute('width')).toBe('1200')
    expect(img?.getAttribute('alt')).toBe('')
  })

  it('has no picture element without a picture, nor a description without one', () => {
    const link = shown({ description: null, image_url: null })
    expect(link.querySelector('img')).toBeNull()
    expect(link.querySelector('.link-card-description')).toBeNull()
  })

  it('removes a picture that does not load', () => {
    const link = shown()
    act(() => {
      link.querySelector('img')?.dispatchEvent(new Event('error'))
    })
    expect(link.querySelector('img')).toBeNull()
  })
})
