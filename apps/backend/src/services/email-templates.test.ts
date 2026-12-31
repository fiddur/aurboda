import { describe, expect, test } from 'vitest'

import {
  confirmWaitEmail,
  emailChangedNoticeEmail,
  escapeHtml,
  recoveryEmail,
  recoveryLink,
  recoveryNoticeEmail,
  testEmail,
  trialEndingEmail,
  verificationEmail,
  verifyEmailLink,
  wayInAddedEmail,
} from './email-templates.ts'

describe('links', () => {
  test('point at the web pages with the token encoded, whatever trailing slash the host has', () => {
    expect(verifyEmailLink('https://aurboda.example/', 'a+b/c')).toBe(
      'https://aurboda.example/verify-email?token=a%2Bb%2Fc',
    )
    expect(recoveryLink('https://aurboda.example', 'tok-_1')).toBe(
      'https://aurboda.example/recover?token=tok-_1',
    )
  })
})

describe('escapeHtml', () => {
  test('escapes the characters that break out of text or an attribute', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
  })
})

describe('messages', () => {
  const link = 'https://aurboda.example/recover?token=abc&x="y"'

  test('verification and recovery mails carry the link in both parts and name the username', () => {
    for (const message of [
      verificationEmail({ link, username: 'alice' }),
      recoveryEmail({ link, username: 'alice' }),
    ]) {
      expect(message.text).toContain(link)
      expect(message.text).toContain('alice')
      expect(message.html).toContain('href="https://aurboda.example/recover?token=abc&amp;x=&quot;y&quot;"')
      expect(message.html).toContain('<strong>alice</strong>')
      expect(message.html).not.toContain('<img')
    }
  })

  test('the username is HTML-escaped', () => {
    const { html } = verificationEmail({ link, username: '<b>x</b>' })
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;')
    expect(html).not.toContain('<b>x</b>')
  })

  test('recovery notices carry no link', () => {
    const reset = recoveryNoticeEmail({ kind: 'password_reset', username: 'alice' })
    const signIn = recoveryNoticeEmail({ kind: 'recovery_sign_in', username: 'alice' })
    expect(reset.subject).toBe('Your Aurboda password was reset')
    expect(signIn.subject).toBe('Your Aurboda account was signed in to with a recovery link')
    for (const message of [reset, signIn]) {
      expect(message.text).not.toMatch(/https?:/)
      expect(message.html).not.toContain('href')
    }
  })

  test('the recovery mail says a new password signs out other devices', () => {
    const message = recoveryEmail({ link, username: 'alice' })
    for (const part of [message.text, message.html]) {
      expect(part).toContain('signs you out on every other device and browser, the Android app included')
      expect(part).toContain(
        'Passkeys, linked sign-in providers, API tokens and MCP connections keep working',
      )
    }
  })

  test('the reset and change notices say other devices were signed out, the recovery sign-in does not', () => {
    const changed = recoveryNoticeEmail({ kind: 'password_changed', username: 'alice' })
    expect(changed.subject).toBe('Your Aurboda password was changed')
    expect(changed.text).toContain('was just changed in Settings')
    for (const kind of ['password_reset', 'password_changed'] as const) {
      const message = recoveryNoticeEmail({ kind, username: 'alice' })
      for (const part of [message.text, message.html]) {
        expect(part).toContain('the Android app included, has been signed out')
        expect(part).toContain('Passkeys, linked sign-in providers, API tokens and MCP connections were kept')
        expect(part).toContain('and then choose Sign out everywhere')
      }
    }
    const signIn = recoveryNoticeEmail({ kind: 'recovery_sign_in', username: 'alice' })
    expect(signIn.text).not.toContain('signed out')
    expect(signIn.html).not.toContain('signed out')
  })

  test('the mail about a new way to sign in says that a new password does not close it', () => {
    const passkey = wayInAddedEmail({ change: 'passkey_added', username: '<b>x</b>' })
    expect(passkey.text).toBe(
      [
        'A passkey was just added to the Aurboda account <b>x</b>. It can be used to sign in, also after the password is changed or reset.',
        'If that was not you, sign in and go to Settings. There, change your password if you sign in with one, delete the passkey, and last choose Sign out everywhere. Remove any API token or MCP connection you do not recognise too, and tell the server admin.',
      ].join('\n\n'),
    )
    expect(passkey.html).toContain('&lt;b&gt;x&lt;/b&gt;')
    const provider = wayInAddedEmail({ change: 'provider_linked', username: 'alice' })
    expect(provider.text).toContain('A sign-in provider was just linked to the Aurboda account alice.')
    expect(provider.text).toContain('unlink the provider, and last choose Sign out everywhere')
    for (const { html, text } of [passkey, provider]) {
      expect(text).not.toMatch(/https?:/)
      expect(html).not.toContain('href')
    }
  })

  test('the email change notices say what happened and from when recovery works', () => {
    const recoveryFrom = new Date('2026-12-28T23:30:00Z')
    const changed = emailChangedNoticeEmail({ kind: 'changed', recoveryFrom, username: 'alice' })
    expect(changed.subject).toBe('The email address of your Aurboda account was changed')
    expect(changed.text).toBe(
      [
        'The email address of the Aurboda account alice was just changed in Settings, away from this address.',
        'The new address cannot be used to recover the account before 28 December 2026.',
        'If that was not you, sign in and go to Settings. There, change your password if you sign in with one, remove any passkey or sign-in provider you do not recognise, set the address back, and last choose Sign out everywhere. Remove any API token or MCP connection you do not recognise too, and tell the server admin.',
      ].join('\n\n'),
    )
    const removed = emailChangedNoticeEmail({ kind: 'removed', recoveryFrom, username: '<b>x</b>' })
    expect(removed.subject).toBe('The email address of your Aurboda account was removed')
    expect(removed.text).toContain('was just removed in Settings.')
    expect(removed.text).toContain(
      'An address added now cannot be used to recover the account before 28 December 2026.',
    )
    expect(removed.html).toContain('&lt;b&gt;x&lt;/b&gt;')
    expect(removed.html).not.toContain('<b>x</b>')
  })

  test('the mail about a wait says when, what to do, and carries no link', () => {
    const { html, subject, text } = confirmWaitEmail({ from: '2027-01-01 at 10:53', username: '<alice>' })
    expect(subject).toBe('Someone wants to skip a safety step on your Aurboda account')
    expect(text.split('\n\n')).toEqual([
      'A device that is logged in to the Aurboda account <alice> asked to make important changes without a password, passkey or sign-in provider. It can do so from 2027-01-01 at 10:53 (UTC), unless someone signs in to the account before then.',
      'If this was you, there is nothing to do.',
      'If not, log in to Aurboda now and choose Sign out everywhere under Settings. That stops it.',
    ])
    expect(html).toContain('the Aurboda account &lt;alice&gt; asked')
    expect(html).not.toContain('<alice>')
    expect(html + text).not.toMatch(/https?:|href/)
  })

  test('the test mail is fixed', () => {
    expect(testEmail().subject).toBe('Aurboda test mail')
  })
})

describe('trialEndingEmail', () => {
  const base = {
    daysLeft: 3,
    endsAt: new Date('2026-12-17T08:00:00Z'),
    link: 'https://aurboda.example/settings#plan',
    paymentUrl: 'https://pay.example/aurboda?ref="x"',
    priceText: '<5 €/month>',
    username: '<b>x</b>',
  }

  test('says when the trial ends, with the price, payment link and a link to the plan', () => {
    const message = trialEndingEmail(base)
    expect(message.subject).toBe('Your Aurboda trial ends in 3 days')
    expect(message.text).toContain('ends on 2026-12-17 (UTC)')
    expect(message.text).toContain('Price: <5 €/month>')
    expect(message.text).toContain('https://pay.example/aurboda?ref="x"')
    expect(message.text).toContain('https://aurboda.example/settings#plan')
    expect(message.html).toContain('href="https://pay.example/aurboda?ref=&quot;x&quot;"')
    expect(message.html).toContain('href="https://aurboda.example/settings#plan"')
  })

  test('escapes the username and the price in the HTML part', () => {
    const { html } = trialEndingEmail(base)
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;')
    expect(html).toContain('Price: &lt;5 €/month&gt;')
    expect(html).not.toContain('<b>x</b>')
    expect(html).not.toContain('<5 €/month>')
  })

  test('leaves out the price and the payment link when they are not set', () => {
    const message = trialEndingEmail({ ...base, daysLeft: 1, paymentUrl: '', priceText: '' })
    expect(message.subject).toBe('Your Aurboda trial ends within a day')
    expect(message.text).not.toContain('Price')
    expect(message.text).not.toContain('Pay for Aurboda')
    expect(message.html).not.toContain('Pay for Aurboda')
  })
})
