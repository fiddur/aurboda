import type { TrainingInstructions, TrainingInstructionsResponse } from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

const instructionsUrl = `${API_URL}/training-instructions`

const authHeaders = () => ({ Authorization: `Bearer ${auth.value.token}` })

const instructionsOf = (response: TrainingInstructionsResponse): TrainingInstructions => {
  if (!response.data) throw new Error(response.error ?? 'No training instructions in the response')
  return response.data
}

export const fetchTrainingInstructions = async (): Promise<TrainingInstructions> => {
  const response = await axios.get<TrainingInstructionsResponse>(instructionsUrl, { headers: authHeaders() })
  return instructionsOf(response.data)
}

export const saveTrainingInstructions = async (text: string): Promise<TrainingInstructions> => {
  const response = await axios.put<TrainingInstructionsResponse>(
    instructionsUrl,
    { text },
    { headers: authHeaders() },
  )
  return instructionsOf(response.data)
}
