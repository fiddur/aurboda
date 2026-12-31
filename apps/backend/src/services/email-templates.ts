export interface MailMessage {
  subject: string
  text: string
  html: string
}

const HTML_ESCAPES: Record<string, string> = {
  '"': '&quot;',
  '&': '&amp;',
  "'": '&#39;',
  '<': '&lt;',
  '>': '&gt;',
}

export const escapeHtml = (value: string): string => value.replaceAll(/[&<>"']/g, (c) => HTML_ESCAPES[c])

const withToken = (webHost: string, path: string, token: string): string =>
  `${webHost.replace(/\/+$/, '')}${path}?token=${encodeURIComponent(token)}`

export const verifyEmailLink = (webHost: string, token: string): string =>
  withToken(webHost, '/verify-email', token)

export const recoveryLink = (webHost: string, token: string): string => withToken(webHost, '/recover', token)

const paragraphs = (lines: string[]): string => lines.map((line) => `<p>${line}</p>`).join('\n')

const page = (body: string): string =>
  `<!doctype html>\n<html><body style="font-family: sans-serif; line-height: 1.5">\n${body}\n</body></html>`

const linkParagraph = (link: string, label: string): string =>
  `<p><a href="${escapeHtml(link)}">${escapeHtml(label)}</a></p>`

export const verificationEmail = ({ username, link }: { username: string; link: string }): MailMessage => ({
  html: page(
    [
      paragraphs([
        `Someone, probably you, set this address as the email of the Aurboda account <strong>${escapeHtml(username)}</strong>.`,
        'Confirm it with this link (valid for 24 hours):',
      ]),
      linkParagraph(link, 'Confirm the address'),
      paragraphs([
        'Only a confirmed address is used, for password reset and account recovery. If you did not ask for this, ignore this mail.',
      ]),
    ].join('\n'),
  ),
  subject: 'Confirm your Aurboda email address',
  text: [
    `Someone, probably you, set this address as the email of the Aurboda account "${username}".`,
    '',
    'Confirm it with this link (valid for 24 hours):',
    link,
    '',
    'Only a confirmed address is used, for password reset and account recovery. If you did not ask for this, ignore this mail.',
  ].join('\n'),
})

const RESET_SIGNS_OUT =
  'Setting a new password signs you out on every other device and browser, the Android app included. Passkeys, linked sign-in providers, API tokens and MCP connections keep working.'

export const recoveryEmail = ({ username, link }: { username: string; link: string }): MailMessage => ({
  html: page(
    [
      paragraphs([
        `Someone, probably you, asked to recover the Aurboda account <strong>${escapeHtml(username)}</strong>.`,
        'With this link you can set a new password, or sign in and add a new passkey. It works once, within 30 minutes:',
      ]),
      linkParagraph(link, 'Recover the account'),
      paragraphs([RESET_SIGNS_OUT, 'If you did not ask for this, ignore this mail: nothing changes.']),
    ].join('\n'),
  ),
  subject: 'Recover your Aurboda account',
  text: [
    `Someone, probably you, asked to recover the Aurboda account "${username}".`,
    '',
    'With this link you can set a new password, or sign in and add a new passkey. It works once, within 30 minutes:',
    link,
    '',
    RESET_SIGNS_OUT,
    '',
    'If you did not ask for this, ignore this mail: nothing changes.',
  ].join('\n'),
})

export type RecoveryNoticeKind =
  | 'password_reset'
  | 'password_changed'
  | 'password_removed'
  | 'recovery_sign_in'

const NOTICE_SUBJECTS: Record<RecoveryNoticeKind, string> = {
  password_changed: 'Your Aurboda password was changed',
  password_removed: 'Your Aurboda password was removed',
  password_reset: 'Your Aurboda password was reset',
  recovery_sign_in: 'Your Aurboda account was signed in to with a recovery link',
}

const noticeSentence = (kind: RecoveryNoticeKind, username: string): string =>
  ({
    password_changed: `The password of the Aurboda account ${username} was just changed in Settings.`,
    password_removed: `The password of the Aurboda account ${username} was just removed in Settings: it signs in with its passkeys and sign-in providers only.`,
    password_reset: `The password of the Aurboda account ${username} was just reset with a recovery link sent to this address.`,
    recovery_sign_in: `The Aurboda account ${username} was just signed in to with a recovery link sent to this address.`,
  })[kind]

const SIGNED_OUT_NOTICE =
  'Every other device and browser that was signed in, the Android app included, has been signed out. Passkeys, linked sign-in providers, API tokens and MCP connections were kept: remove any you do not recognise under Settings, and then choose Sign out everywhere there.'

export const recoveryNoticeEmail = ({
  username,
  kind,
}: {
  username: string
  kind: RecoveryNoticeKind
}): MailMessage => {
  const closing = 'If that was not you, recover the account again and tell the server admin.'
  const signedOut = kind === 'recovery_sign_in' ? [] : [SIGNED_OUT_NOTICE]
  return {
    html: page(paragraphs([escapeHtml(noticeSentence(kind, username)), ...signedOut, closing])),
    subject: NOTICE_SUBJECTS[kind],
    text: [noticeSentence(kind, username), ...signedOut.flatMap((line) => ['', line]), '', closing].join(
      '\n',
    ),
  }
}

/** Signing out comes last: removing a passkey or a provider does not end a session made with it. */
const ifNotYou = (steps: string): string =>
  `If that was not you, sign in and go to Settings. There, change your password if you sign in with one, ${steps}, and last choose Sign out everywhere. Remove any API token or MCP connection you do not recognise too, and tell the server admin.`

const ADDED_WAYS_IN = {
  passkey_added: {
    remove: 'delete the passkey',
    sentence: (username: string) => `A passkey was just added to the Aurboda account ${username}.`,
    subject: 'A passkey was added to your Aurboda account',
  },
  provider_linked: {
    remove: 'unlink the provider',
    sentence: (username: string) => `A sign-in provider was just linked to the Aurboda account ${username}.`,
    subject: 'A sign-in provider was linked to your Aurboda account',
  },
}

export const wayInAddedEmail = ({
  username,
  change,
}: {
  username: string
  change: keyof typeof ADDED_WAYS_IN
}): MailMessage => {
  const { remove, sentence, subject } = ADDED_WAYS_IN[change]
  const lines = [
    `${sentence(username)} It can be used to sign in, also after the password is changed or reset.`,
    ifNotYou(remove),
  ]
  return {
    html: page(paragraphs(lines.map(escapeHtml))),
    subject,
    text: lines.join('\n\n'),
  }
}

export interface EmailChangeNotice {
  kind: 'changed' | 'removed'
  /** When recovery by email works again. */
  recoveryFrom: Date
}

const longDate = (date: Date): string =>
  date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC', year: 'numeric' })

/** For the address the account had before; it never names the new one. */
export const emailChangedNoticeEmail = ({
  username,
  kind,
  recoveryFrom,
}: EmailChangeNotice & { username: string }): MailMessage => {
  const date = longDate(recoveryFrom)
  const lines = [
    kind === 'changed'
      ? `The email address of the Aurboda account ${username} was just changed in Settings, away from this address.`
      : `The email address of the Aurboda account ${username} was just removed in Settings.`,
    kind === 'changed'
      ? `The new address cannot be used to recover the account before ${date}.`
      : `An address added now cannot be used to recover the account before ${date}.`,
    ifNotYou('remove any passkey or sign-in provider you do not recognise, set the address back'),
  ]
  return {
    html: page(paragraphs(lines.map(escapeHtml))),
    subject: `The email address of your Aurboda account was ${kind}`,
    text: lines.join('\n\n'),
  }
}

/** `from` is when that device can go on, as the text says it. */
export const confirmWaitEmail = ({ username, from }: { username: string; from: string }): MailMessage => {
  const lines = [
    `A device that is logged in to the Aurboda account ${username} asked to make important changes without a password, passkey or sign-in provider. It can do so from ${from} (UTC), unless someone signs in to the account before then.`,
    'If this was you, there is nothing to do.',
    'If not, log in to Aurboda now and choose Sign out everywhere under Settings. That stops it.',
  ]
  return {
    html: page(paragraphs(lines.map(escapeHtml))),
    subject: 'Someone wants to skip a safety step on your Aurboda account',
    text: lines.join('\n\n'),
  }
}

export const testEmail = (): MailMessage => ({
  html: page(paragraphs(['This is a test mail from your Aurboda server. Its email settings work.'])),
  subject: 'Aurboda test mail',
  text: 'This is a test mail from your Aurboda server. Its email settings work.',
})

const trialEndsIn = (daysLeft: number): string => (daysLeft <= 1 ? 'within a day' : `in ${daysLeft} days`)

export const trialEndingEmail = ({
  username,
  endsAt,
  daysLeft,
  link,
  priceText,
  paymentUrl,
}: {
  username: string
  endsAt: Date
  daysLeft: number
  link: string
  priceText: string
  paymentUrl: string
}): MailMessage => {
  const endDate = endsAt.toISOString().slice(0, 10)
  const opening = `The free trial of the Aurboda account ${username} ends on ${endDate} (UTC).`
  const price = priceText ? `Price: ${priceText}` : null
  const settings = 'Your plan is in Settings:'
  return {
    html: page(
      [
        paragraphs([
          `The free trial of the Aurboda account <strong>${escapeHtml(username)}</strong> ends on ${endDate} (UTC).`,
          ...(price ? [escapeHtml(price)] : []),
        ]),
        ...(paymentUrl ? [linkParagraph(paymentUrl, 'Pay for Aurboda')] : []),
        paragraphs([settings]),
        linkParagraph(link, 'Open your plan'),
      ].join('\n'),
    ),
    subject: `Your Aurboda trial ends ${trialEndsIn(daysLeft)}`,
    text: [
      opening,
      ...(price ? ['', price] : []),
      ...(paymentUrl ? ['', 'Pay for Aurboda:', paymentUrl] : []),
      '',
      settings,
      link,
    ].join('\n'),
  }
}
