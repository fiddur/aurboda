import axios from 'axios'

/** Whether a request failed because the server answered 404, as opposed to not answering or failing. */
export const isNotFound = (error: unknown): boolean =>
  axios.isAxiosError(error) && error.response?.status === 404

/** A query's `retry`: once more after a failure, but not after a 404, which would answer the same. */
export const retryUnlessNotFound = (failures: number, error: unknown): boolean =>
  !isNotFound(error) && failures < 1
