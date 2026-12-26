/**
 * Whether a password may be checked for `name` at all. Every account has its own database. A Postgres
 * role without one, the backend's own service role above all, must be refused before the check:
 * Postgres verifies the password before it looks for the database, so its answer would confirm a
 * guess at that role's password.
 */
export const isSignInAccount = async (
  name: string,
  userExists: (username: string) => Promise<boolean>,
): Promise<boolean> => name !== process.env.PGUSER && (await userExists(name))
