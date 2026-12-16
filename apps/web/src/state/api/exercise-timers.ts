import type {
  ClearExerciseTimerResponse,
  ExerciseTimer,
  ExerciseTimerResponse,
  ExerciseTimersResponse,
  TimerInput,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

const timersUrl = `${API_URL}/exercise-timers`

const authHeaders = () => ({ Authorization: `Bearer ${auth.value.token}` })

export const fetchExerciseTimers = async (): Promise<ExerciseTimer[]> => {
  const response = await axios.get<ExerciseTimersResponse>(timersUrl, { headers: authHeaders() })
  if (!response.data.data) throw new Error(response.data.error ?? 'No exercise timers in the response')
  return response.data.data
}

export const saveExerciseTimer = async (exercise: string, timer: TimerInput): Promise<ExerciseTimer> => {
  const response = await axios.put<ExerciseTimerResponse>(
    timersUrl,
    { exercise, timer },
    { headers: authHeaders() },
  )
  if (!response.data.data) throw new Error(response.data.error ?? 'No exercise timer in the response')
  return response.data.data
}

export const clearExerciseTimer = async (exercise: string): Promise<boolean> => {
  const response = await axios.delete<ClearExerciseTimerResponse>(timersUrl, {
    headers: authHeaders(),
    params: { exercise },
  })
  return response.data.cleared
}
