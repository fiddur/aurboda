import type {
  AddTestRunBody,
  TestRun,
  TestRunResponse,
  TestRunsQuery,
  TestRunsResponse,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'
import { apiErrorMessage } from './feed'

const authHeaders = () => ({ Authorization: `Bearer ${auth.value.token}` })

const withMessage = async <T>(request: () => Promise<T>, fallback: string): Promise<T> => {
  try {
    return await request()
  } catch (error) {
    throw new Error(apiErrorMessage(error, fallback), { cause: error })
  }
}

export const fetchTestRuns = (query: Partial<TestRunsQuery>): Promise<TestRunsResponse> =>
  withMessage(async () => {
    const response = await axios.get<TestRunsResponse>(`${API_URL}/test-runs`, {
      headers: authHeaders(),
      params: query,
    })
    return response.data
  }, 'Couldn’t load your test runs. Please try again.')

export const addTestRun = (body: AddTestRunBody): Promise<TestRunResponse> =>
  withMessage(async () => {
    const response = await axios.post<TestRunResponse>(`${API_URL}/test-runs`, body, {
      headers: authHeaders(),
    })
    return response.data
  }, 'Couldn’t save the run. Please try again.')

export const deleteTestRun = (id: string): Promise<TestRun | undefined> =>
  withMessage(async () => {
    const response = await axios.delete<TestRunResponse>(`${API_URL}/test-runs/${encodeURIComponent(id)}`, {
      headers: authHeaders(),
    })
    return response.data.test_run
  }, 'Couldn’t delete the run. Please try again.')

export const restoreTestRun = (id: string): Promise<TestRun | undefined> =>
  withMessage(async () => {
    const response = await axios.post<TestRunResponse>(
      `${API_URL}/test-runs/${encodeURIComponent(id)}/restore`,
      undefined,
      { headers: authHeaders() },
    )
    return response.data.test_run
  }, 'Couldn’t restore the run. Please try again.')
