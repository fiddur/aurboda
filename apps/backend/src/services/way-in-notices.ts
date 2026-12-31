import type { Mailer } from './email.ts'

import { wayInAddedEmail } from './email-templates.ts'

export type WayInChange = 'passkey_added' | 'passkey_deleted' | 'provider_linked' | 'provider_unlinked'

const AUDIT_MESSAGES: Record<WayInChange, string> = {
  passkey_added: 'Passkey added',
  passkey_deleted: 'Passkey deleted',
  provider_linked: 'Sign-in provider linked',
  provider_unlinked: 'Sign-in provider unlinked',
}

/** Tells the person about a passkey or a linked provider that was added to, or removed from, their account. */
export type WayInNotifier = (
  username: string,
  change: WayInChange,
  /** The passkey's nickname or the provider's name; only in the audit log, never in the mail. */
  name?: string | null,
) => Promise<void>

export const createWayInNotifier =
  ({
    audit,
    mailer,
    log = console,
  }: {
    audit: (username: string, message: string, details?: Record<string, unknown>) => Promise<void>
    mailer: Pick<Mailer, 'sendAccountEmail'>
    log?: Pick<Console, 'error'>
  }): WayInNotifier =>
  async (username, change, name) => {
    if (change === 'passkey_added' || change === 'provider_linked') {
      void mailer
        .sendAccountEmail(username, wayInAddedEmail({ change, username }), 'recovery_notice')
        .catch(() => log.error('⚠️ Mail about a new way to sign in failed'))
    }
    await audit(username, AUDIT_MESSAGES[change], name ? { name } : undefined)
  }
