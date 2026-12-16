import { query } from './connection.ts'

export interface TrainingInstructionsRecord {
  text: string
  updated_at: Date
}

export const getTrainingInstructions = async (user: string): Promise<TrainingInstructionsRecord | null> => {
  const result = await query<TrainingInstructionsRecord>(
    user,
    `SELECT text, updated_at FROM training_instructions WHERE singleton`,
  )
  return result.rows[0] ?? null
}

export const setTrainingInstructions = async (
  user: string,
  text: string,
): Promise<TrainingInstructionsRecord> => {
  const result = await query<TrainingInstructionsRecord>(
    user,
    `INSERT INTO training_instructions (singleton, text, updated_at)
     VALUES (true, $1, NOW())
     ON CONFLICT (singleton) DO UPDATE SET text = EXCLUDED.text, updated_at = NOW()
     RETURNING text, updated_at`,
    [text],
  )
  return result.rows[0]
}

export const clearTrainingInstructions = async (user: string): Promise<void> => {
  await query(user, `DELETE FROM training_instructions WHERE singleton`)
}
