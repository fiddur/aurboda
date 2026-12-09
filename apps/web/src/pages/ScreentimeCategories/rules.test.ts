import { describe, expect, test } from 'vitest'

import {
  appendRuleTerm,
  escapeRegexChars,
  removeRuleTerm,
  ruleMatchForApp,
  suggestEntryTerm,
  suggestTitleKeyword,
} from './rules'

describe('escapeRegexChars', () => {
  test('escapes regex metacharacters', () => {
    expect(escapeRegexChars('a.b*c(d)|e')).toBe('a\\.b\\*c\\(d\\)\\|e')
  })
})

describe('appendRuleTerm', () => {
  test('starts a rule from nothing', () => {
    expect(appendRuleTerm(undefined, 'Slack')).toBe('Slack')
    expect(appendRuleTerm('', 'Slack')).toBe('Slack')
  })

  test('appends to an existing rule', () => {
    expect(appendRuleTerm('Slack', 'Discord')).toBe('Slack|Discord')
  })

  test('keeps an existing escaped term and a hand-written regex byte for byte', () => {
    expect(appendRuleTerm('org\\.mozilla\\.Thunderbird|nude mus.*', 'Signal')).toBe(
      'org\\.mozilla\\.Thunderbird|nude mus.*|Signal',
    )
  })

  test('does not add a term the rule already has', () => {
    expect(appendRuleTerm('Slack|org\\.mozilla\\.Thunderbird', 'org.mozilla.Thunderbird')).toBe(
      'Slack|org\\.mozilla\\.Thunderbird',
    )
  })

  test('escapes a term with regex characters', () => {
    expect(appendRuleTerm('Slack', 'C++ (IDE)')).toBe('Slack|C\\+\\+ \\(IDE\\)')
  })
})

describe('removeRuleTerm', () => {
  test('drops the plain and the escaped spelling, ignoring case, and keeps the rest as written', () => {
    expect(removeRuleTerm('nude mus.*|org\\.mozilla\\.Thunderbird|Slack', 'org.mozilla.thunderbird')).toBe(
      'nude mus.*|Slack',
    )
    expect(removeRuleTerm('slack|Discord', 'Slack')).toBe('Discord')
  })

  test('gives undefined when the only term goes', () => {
    expect(removeRuleTerm('Slack', 'Slack')).toBeUndefined()
  })
})

describe('ruleMatchForApp', () => {
  const rule = (rule_regex: string | undefined, ignore_case = true) => ({ ignore_case, rule_regex })

  test('finds the term spelling the app name, plain or escaped, ignoring case', () => {
    expect(ruleMatchForApp(rule('Discord|slack'), { activity: 'Slack', titles: [] })).toEqual({
      by: 'name',
      term: 'slack',
    })
    expect(
      ruleMatchForApp(rule('org\\.mozilla\\.Thunderbird'), {
        activity: 'org.mozilla.Thunderbird',
        titles: [],
      }),
    ).toEqual({ by: 'name', term: 'org\\.mozilla\\.Thunderbird' })
  })

  test('falls back to a term matching the app name as a pattern', () => {
    expect(ruleMatchForApp(rule('Slack|nude mus.*'), { activity: 'nude musician', titles: [] })).toEqual({
      by: 'pattern',
      term: 'nude mus.*',
    })
  })

  test('falls back to a term matching one of its titles', () => {
    expect(
      ruleMatchForApp(rule('GitHub|Inbox'), { activity: 'Firefox', titles: ['News', 'Inbox - Proton Mail'] }),
    ).toEqual({ by: 'title', term: 'Inbox' })
  })

  test('falls back to a term matching one of its sites, before its titles', () => {
    expect(
      ruleMatchForApp(rule('Inbox|github\\.com'), {
        activity: 'Firefox',
        sites: ['github.com'],
        titles: ['Inbox - Proton Mail'],
      }),
    ).toEqual({ by: 'site', term: 'github\\.com' })
    expect(
      ruleMatchForApp(rule('github\\.com'), { activity: 'Firefox', sites: ['gitlab.com'], titles: [] }),
    ).toBeUndefined()
  })

  test('keeps to the case setting', () => {
    expect(ruleMatchForApp(rule('inbox', false), { activity: 'Firefox', titles: ['Inbox'] })).toBeUndefined()
    expect(ruleMatchForApp(rule('inbox', true), { activity: 'Firefox', titles: ['Inbox'] })).toEqual({
      by: 'title',
      term: 'inbox',
    })
  })

  test('finds nothing without a rule, and skips empty and invalid terms', () => {
    expect(ruleMatchForApp(rule(undefined), { activity: 'Slack', titles: [] })).toBeUndefined()
    expect(ruleMatchForApp(rule('(Work|'), { activity: 'Slack', titles: ['Work'] })).toBeUndefined()
  })
})

describe('suggestTitleKeyword', () => {
  test('picks the shortest part of a browser title, leaving out the browser', () => {
    expect(suggestTitleKeyword('Inbox - Proton Mail — Mozilla Firefox')).toBe('Inbox')
  })

  test('returns the whole title when it has no separator', () => {
    expect(suggestTitleKeyword('Terminal')).toBe('Terminal')
  })
})

describe('suggestEntryTerm', () => {
  test('takes a site whole, and a keyword from a window title', () => {
    expect(suggestEntryTerm({ is_site: true, title: 'docs.example.com' })).toEqual({
      isSite: true,
      term: 'docs.example.com',
    })
    expect(suggestEntryTerm({ title: 'Inbox - Proton Mail — Mozilla Firefox' })).toEqual({
      isSite: false,
      term: 'Inbox',
    })
    expect(suggestEntryTerm({})).toBeUndefined()
  })
})
