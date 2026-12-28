import axios from 'axios'

/** Whether a request failed because the server answered 404, as opposed to not answering or failing. */
export const isNotFound = (error: unknown): boolean =>
  axios.isAxiosError(error) && error.response?.status === 404
