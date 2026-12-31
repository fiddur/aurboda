import type {
  BaseResponse,
  Scorecard,
  ScorecardDefinitionInput,
  ScorecardResponse,
  ScorecardTemplate,
  ScorecardTemplatesResponse,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'
import { apiErrorMessage } from './feed'

const scorecardUrl = `${API_URL}/scorecard`

const authHeaders = () => ({ Authorization: `Bearer ${auth.value.token}` })

const withMessage = async <T>(request: () => Promise<T>, fallback: string): Promise<T> => {
  try {
    return await request()
  } catch (error) {
    throw new Error(apiErrorMessage(error, fallback), { cause: error })
  }
}

const scorecardOf = (response: ScorecardResponse): Scorecard => {
  if (!response.scorecard) throw new Error(response.error ?? 'No scorecard in the answer')
  return response.scorecard
}

export interface ScorecardState {
  restorable: boolean
  scorecard: Scorecard | null
}

export const fetchScorecard = async (): Promise<ScorecardState> => {
  const response = await axios.get<ScorecardResponse>(scorecardUrl, { headers: authHeaders() })
  return { restorable: response.data.restorable ?? false, scorecard: response.data.scorecard ?? null }
}

export const fetchScorecardTemplates = async (): Promise<ScorecardTemplate[]> => {
  const response = await axios.get<ScorecardTemplatesResponse>(`${API_URL}/scorecard-templates`, {
    headers: authHeaders(),
  })
  return response.data.templates
}

export const setScorecard = (definition: ScorecardDefinitionInput): Promise<Scorecard> =>
  withMessage(async () => {
    const response = await axios.put<ScorecardResponse>(scorecardUrl, definition, { headers: authHeaders() })
    return scorecardOf(response.data)
  }, 'Couldn’t set up the scorecard. Please try again.')

export const deleteScorecard = (): Promise<void> =>
  withMessage(async () => {
    await axios.delete<BaseResponse>(scorecardUrl, { headers: authHeaders() })
  }, 'Couldn’t delete the scorecard. Please try again.')

export const restoreScorecard = (): Promise<Scorecard> =>
  withMessage(async () => {
    const response = await axios.post<ScorecardResponse>(`${scorecardUrl}/restore`, undefined, {
      headers: authHeaders(),
    })
    return scorecardOf(response.data)
  }, 'Couldn’t restore the scorecard. Please try again.')
