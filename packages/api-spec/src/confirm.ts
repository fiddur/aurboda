/** How long a session counts as confirmed after a sign-in. Using it does not extend it. */
export const CONFIRMATION_MINUTES = 30

/** How long a session waits that cannot confirm. After that it counts as confirmed, for as many days again. */
export const CONFIRMATION_WAIT_DAYS = 3

/** The `code` of the 403 for an action that is only for a confirmed session; the web app then asks and sends it again. */
export const CONFIRM_REQUIRED_CODE = 'confirm_required'
