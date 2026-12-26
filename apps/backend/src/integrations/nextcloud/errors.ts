/** Nextcloud could not be reached or answered wrong; `status` is its HTTP status when it answered. */
export class NextcloudApiError extends Error {
  readonly status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'NextcloudApiError'
    this.status = status
  }
}

/** What the user asked for cannot be done as asked: a bad address, no connection, an unknown calendar. */
export class NextcloudInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NextcloudInputError'
  }
}

const OVERSIZED_ANSWER = 'NextcloudOversizedAnswerError'

export const oversizedAnswer = (): NextcloudApiError =>
  Object.assign(new NextcloudApiError('Nextcloud sent more than expected'), {
    name: OVERSIZED_ANSWER,
  })

/** An answer that went on past what is read of it, for a file the size Nextcloud listed. */
export const isOversizedAnswer = (error: unknown): boolean =>
  error instanceof NextcloudApiError && error.name === OVERSIZED_ANSWER
