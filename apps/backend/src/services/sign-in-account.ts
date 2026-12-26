export interface SignInAccountDeps {
  /** The Postgres role the backend itself connects as (`PGUSER`). */
  serviceRole: string | undefined
  userExists: (username: string) => Promise<boolean>
}

/**
 * Whether a password may be checked for `name` at all. Every account has its own database. A Postgres
 * role without one, the backend's own service role above all, must be refused before the check:
 * Postgres verifies the password before it looks for the database, so its answer would confirm a
 * guess at that role's password.
 */
export const isSignInAccount = async (
  name: string,
  { serviceRole, userExists }: SignInAccountDeps,
): Promise<boolean> => name !== serviceRole && (await userExists(name))
