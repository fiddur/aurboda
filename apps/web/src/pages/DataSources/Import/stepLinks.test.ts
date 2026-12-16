import { archiveImportSources } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { stepParts } from './stepLinks'

const links = (step: string): string[] =>
  stepParts(step).flatMap((part) => (typeof part === 'string' ? [] : [part.href]))

describe('stepParts', () => {
  test('a step without a site is one text part', () => {
    expect(stepParts('Choose the ZIP file here.')).toEqual(['Choose the ZIP file here.'])
  })

  test('links a site with a path, keeping the brackets and the full stop as text', () => {
    expect(
      stepParts('Open lastfm.ghan.nl/export (or the older mainstream.ghan.nl/export.html) in a browser.'),
    ).toEqual([
      'Open ',
      { href: 'https://lastfm.ghan.nl/export', label: 'lastfm.ghan.nl/export' },
      ' (or the older ',
      { href: 'https://mainstream.ghan.nl/export.html', label: 'mainstream.ghan.nl/export.html' },
      ') in a browser.',
    ])
  })

  test('a site that ends the sentence leaves the full stop out of the link', () => {
    expect(stepParts('Sign in at account.polar.com.')).toEqual([
      'Sign in at ',
      { href: 'https://account.polar.com', label: 'account.polar.com' },
      '.',
    ])
  })

  test('file names and service names are not links', () => {
    expect(links('Choose export.zip here, gzipped (.fit.gz) or not.')).toEqual([])
    expect(links('Enter your Last.fm username.')).toEqual([])
  })

  test('the parts join back to the step', () => {
    for (const source of archiveImportSources) {
      for (const step of source.how_to_export) {
        const joined = stepParts(step)
          .map((part) => (typeof part === 'string' ? part : part.label))
          .join('')
        expect(joined).toBe(step)
      }
    }
  })

  test('every site the built-in steps name becomes a link', () => {
    const all = archiveImportSources.flatMap((source) => source.how_to_export.flatMap(links))
    expect(all).toEqual(
      expect.arrayContaining([
        'https://strava.com',
        'https://garmin.com',
        'https://takeout.google.com',
        'https://account.polar.com',
        'https://membership.ouraring.com',
        'https://lastfm.ghan.nl/export',
        'https://mainstream.ghan.nl/export.html',
      ]),
    )
  })
})
