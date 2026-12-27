import { describe, expect, it } from 'vitest'

import { recipeAddressFromText, siteAddressFromText } from './recipeAddress'

describe('recipeAddressFromText', () => {
  it.each([
    ['https://byggvir.example/r/buns', 'https://byggvir.example/r/buns', 'byggvir.example'],
    ['  https://byggvir.example/r/buns \n', 'https://byggvir.example/r/buns', 'byggvir.example'],
    ['http://site.example/soup', 'https://site.example/soup', 'site.example'],
    ['HTTPS://Site.Example/Soup', 'https://site.example/Soup', 'site.example'],
    ['https://site.example', 'https://site.example/', 'site.example'],
    ['www.site.example/soup?a=1', 'https://www.site.example/soup?a=1', 'www.site.example'],
    ['site.example:8443/soup', 'https://site.example:8443/soup', 'site.example:8443'],
    ['köket.se/soppa', 'https://xn--kket-5qa.se/soppa', 'xn--kket-5qa.se'],
  ])('reads %j', (text, url, host) => {
    expect(recipeAddressFromText(text)).toEqual({ host, url })
  })

  it('keeps the key of a private link', () => {
    expect(recipeAddressFromText('https://byggvir.example/r/buns?key=abc')?.url).toBe(
      'https://byggvir.example/r/buns?key=abc',
    )
  })

  it.each([
    '',
    'oat milk',
    'site.example',
    'site.example/',
    'milk/cream',
    '1.5/2',
    'https://',
    'https://by',
    'ftp://site.example/soup',
    'see https://site.example/soup',
    'https://site.example/soup is good',
    '7310865004703',
  ])('leaves %j to the food search', (text) => {
    expect(recipeAddressFromText(text)).toBeNull()
  })
})

describe('siteAddressFromText', () => {
  it.each([
    ['byggvir.example', 'https://byggvir.example/'],
    [' http://site.example:8443/soup?a=1 ', 'https://site.example:8443/soup?a=1'],
    ['HTTPS://Site.Example', 'https://site.example/'],
  ])('reads %j', (text, url) => {
    expect(siteAddressFromText(text)).toBe(url)
  })

  it.each(['', 'byggvir', 'my recipe site', 'ftp://site.example', 'https://'])('refuses %j', (text) => {
    expect(siteAddressFromText(text)).toBeNull()
  })
})
