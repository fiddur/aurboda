import { describe, expect, it } from 'vitest'

import { type SharedText, sharedRecipeAddress } from './sharedRecipeAddress'

const BUNS = 'https://byggvir.example/r/buns'

describe('sharedRecipeAddress', () => {
  it.each<[string, SharedText, string]>([
    ['an address alone', { url: BUNS }, BUNS],
    ['an address inside a sentence', { text: `Look at ${BUNS} for the weekend` }, BUNS],
    ['an address after a line break', { text: `Moon buns\n${BUNS}` }, BUNS],
    ['trailing punctuation', { text: `Have you seen ${BUNS}?!` }, BUNS],
    ['an address in brackets', { text: `Moon buns (${BUNS}).` }, BUNS],
    ['brackets of its own', { text: 'https://site.example/pie_(food)' }, 'https://site.example/pie_(food)'],
    ['quotes and angle brackets', { text: `"${BUNS}" <https://b.example/x>` }, BUNS],
    ['the first of several', { text: `${BUNS}, https://b.example/x` }, BUNS],
    ['the query, without the fragment lost', { url: `${BUNS}?key=a&b=c#top` }, `${BUNS}?key=a&b=c#top`],
    ['http as https', { text: 'http://site.example/soup' }, 'https://site.example/soup'],
    [
      'url before text before title',
      { text: 'https://b.example/x', title: 'https://c.example/x', url: BUNS },
      BUNS,
    ],
    ['text before title', { text: BUNS, title: 'https://c.example/x', url: '' }, BUNS],
    ['the title when nothing else has one', { text: 'Moon buns', title: BUNS }, BUNS],
    ['the next one when the first cannot be read', { text: `https://localhost/x ${BUNS}` }, BUNS],
  ])('finds %s', (_, shared, address) => {
    expect(sharedRecipeAddress(shared)).toBe(address)
  })

  it.each<SharedText>([
    {},
    { text: '', title: '', url: '' },
    { text: 'Moon buns with milk/cream' },
    { url: 'javascript:alert(1)' },
    { url: 'ftp://site.example/soup' },
    { url: 'content://media/1' },
  ])('finds none in %j', (shared) => {
    expect(sharedRecipeAddress(shared)).toBeNull()
  })
})
