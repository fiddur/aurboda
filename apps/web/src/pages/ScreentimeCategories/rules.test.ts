import { describe, expect, test } from 'vitest'

import { appendRuleTerm, escapeRegexChars, removeRuleTerm, suggestTitleKeyword } from './rules'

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

describe('suggestTitleKeyword', () => {
  test('picks the shortest part of a browser title, leaving out the browser', () => {
    expect(suggestTitleKeyword('Inbox - Proton Mail — Mozilla Firefox')).toBe('Inbox')
  })

  test('returns the whole title when it has no separator', () => {
    expect(suggestTitleKeyword('Terminal')).toBe('Terminal')
  })
})
