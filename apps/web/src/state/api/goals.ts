import type {
  GoalHistoryQuery,
  GoalHistoryResponse,
  GoalPreviewBody,
  GoalPreviewResponse,
  GoalProgress,
  GoalsProgressResponse,
  GoalStreakEntry,
  GoalStreaksResponse,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

export const fetchGoalsProgress = async (): Promise<GoalProgress[]> => {
  const { token } = auth.value
  const response = await axios.get<GoalsProgressResponse>(`${API_URL}/goals/progress`, {
    headers: { Authorization: `Bearer ${token}` },
  })

  return response.data.goals
}

/** The current value of a goal that is not saved. */
export const previewGoal = async (
  definition: GoalPreviewBody,
): Promise<Pick<GoalPreviewResponse, 'current' | 'unit'>> => {
  const { token } = auth.value
  const response = await axios.post<GoalPreviewResponse>(`${API_URL}/goals/preview`, definition, {
    headers: { Authorization: `Bearer ${token}` },
  })

  return { current: response.data.current, unit: response.data.unit }
}

export const fetchGoalHistory = async (id: string, query: GoalHistoryQuery): Promise<GoalHistoryResponse> => {
  const { token } = auth.value
  const response = await axios.get<GoalHistoryResponse>(
    `${API_URL}/goals/${encodeURIComponent(id)}/history`,
    {
      headers: { Authorization: `Bearer ${token}` },
      params: query,
    },
  )

  return response.data
}

export const fetchGoalStreaks = async (): Promise<GoalStreakEntry[]> => {
  const { token } = auth.value
  const response = await axios.get<GoalStreaksResponse>(`${API_URL}/goals/streaks`, {
    headers: { Authorization: `Bearer ${token}` },
  })

  return response.data.streaks
}
