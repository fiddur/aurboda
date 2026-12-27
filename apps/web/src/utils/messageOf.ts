/** What to show of a failed request: the server's own sentence when there is one. */
export const messageOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : 'Something went wrong. Try again in a moment.'
