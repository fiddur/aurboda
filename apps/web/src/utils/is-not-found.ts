import axios from 'axios'

import { retryUpTo } from '../state/server-reach'

/** Whether a request failed because the server answered 404, as opposed to not answering or failing. */
export const isNotFound = (error: unknown): boolean =>
  axios.isAxiosError(error) && error.response?.status === 404

/** A query's `retry`: once more after a failure, but not after a 404, which would answer the same. */
export const retryUnlessNotFound = (failures: number, error: Error): boolean =>
  !isNotFound(error) && retryUpTo(1)(failures, error)
