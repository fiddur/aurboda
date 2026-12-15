import type { AuditLogCategory, AuditLogLevel } from '@aurboda/api-spec'

export type AdminAudit = (
  level: AuditLogLevel,
  category: AuditLogCategory,
  message: string,
  details?: Record<string, unknown>,
  options?: { exclude?: string },
) => Promise<void>

export interface AdminAuditDeps {
  getAdmins: () => Promise<string[]>
  write: (
    admin: string,
    level: AuditLogLevel,
    category: AuditLogCategory,
    message: string,
    details?: Record<string, unknown>,
  ) => Promise<void>
  logError?: (message: string, error: unknown) => void
}

/**
 * Writes an entry to every admin's own audit log: the store for an event whose account may be gone,
 * such as a rolled-back sign-up, since the account's audit log goes with its database. Never throws.
 */
export const createAdminAudit =
  ({ getAdmins, write, logError = console.error }: AdminAuditDeps): AdminAudit =>
  async (level, category, message, details, { exclude } = {}) => {
    let admins: string[]
    try {
      admins = await getAdmins()
    } catch (error) {
      logError('⚠️ Could not list admins to audit:', error)
      return
    }
    await Promise.all(
      admins
        .filter((admin) => admin !== exclude)
        .map((admin) =>
          write(admin, level, category, message, details).catch((error: unknown) =>
            logError(`⚠️ Could not write the audit log of ${admin}:`, error),
          ),
        ),
    )
  }
