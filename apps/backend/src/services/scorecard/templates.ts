import type { ScorecardRow, ScorecardTemplate, WorkoutEffortMetric } from '@aurboda/api-spec'

type RowInput = Omit<ScorecardRow, 'better' | 'window_months'> & Partial<Pick<ScorecardRow, 'better'>>

const row = (input: RowInput): ScorecardRow => ({ better: 'higher', window_months: 12, ...input })

const bestMetric = (metric: string) => ({ metric, pick: 'best' as const, type: 'metric' as const })
const latestMetric = (metric: string) => ({ metric, pick: 'latest' as const, type: 'metric' as const })
const record = (measure: 'e1rm' | 'max_time' | 'max_reps', exercise_key: string) => ({
  exercise_key,
  measure,
  type: 'record' as const,
})

const galpin: ScorecardTemplate = {
  areas: [
    {
      id: 'power',
      name: 'Power',
      rows: [
        row({
          id: 'broad_jump',
          name: 'Broad jump',
          reference: { per: 'height', value: 1 },
          source: bestMetric('broad_jump'),
        }),
        row({
          id: 'vertical_jump',
          name: 'Vertical jump',
          reference: { female: 52, male: 61 },
          source: bestMetric('vertical_jump'),
        }),
      ],
    },
    {
      id: 'strength',
      name: 'Strength',
      rows: [
        row({
          id: 'grip_strength',
          minimum: { male: 40 },
          name: 'Grip strength',
          paired_source: bestMetric('grip_strength_right'),
          reference: { female: 35, male: 60 },
          source: bestMetric('grip_strength_left'),
        }),
        row({
          id: 'dead_hang',
          minimum: { value: 30 },
          name: 'Dead hang',
          reference: { value: 60 },
          source: record('max_time', 'dead_hang'),
        }),
        row({
          id: 'leg_extension',
          name: 'Leg extension',
          reference: { per: 'bodyweight', value: 1 },
          source: record('e1rm', 'seated_leg_extension_machine'),
        }),
        row({
          id: 'goblet_squat_hold',
          name: 'Goblet squat hold at half bodyweight',
          reference: { value: 45 },
          source: record('max_time', 'goblet_squat_hold'),
        }),
      ],
    },
    {
      id: 'muscle_mass',
      name: 'Muscle mass',
      rows: [
        row({
          id: 'ffmi',
          name: 'Fat-free mass index',
          reference: { female: 18, male: 20 },
          source: latestMetric('ffmi_normalized'),
        }),
      ],
    },
    {
      id: 'muscular_endurance',
      name: 'Muscular endurance',
      rows: [
        row({
          id: 'push_ups',
          minimum: { male: 10 },
          name: 'Push-ups',
          reference: { female: 15, male: 25 },
          source: record('max_reps', 'push_up'),
        }),
        row({
          id: 'front_plank',
          name: 'Front plank',
          reference: { value: 60 },
          source: record('max_time', 'plank'),
        }),
        row({
          id: 'side_plank',
          name: 'Side plank',
          reference: { value: 45 },
          source: record('max_time', 'side_bridge'),
        }),
      ],
    },
    {
      id: 'anaerobic_capacity',
      name: 'Anaerobic capacity',
      rows: [
        row({
          id: 'heart_rate_recovery',
          name: 'Heart rate recovery, 1 min',
          reference: { value: 30 },
          source: bestMetric('heart_rate_recovery' satisfies WorkoutEffortMetric),
        }),
      ],
    },
    {
      id: 'aerobic_capacity',
      name: 'Aerobic capacity',
      rows: [
        row({
          id: 'vo2_max',
          minimum: { male: 35 },
          name: 'VO2 max',
          reference: { female: 30, male: 50 },
          source: latestMetric('vo2_max'),
        }),
        row({
          better: 'lower',
          id: 'resting_heart_rate',
          name: 'Resting heart rate',
          reference: { value: 60 },
          source: latestMetric('resting_heart_rate'),
          zero_at: 100,
        }),
      ],
    },
    {
      id: 'long_endurance',
      name: 'Long steady endurance',
      rows: [
        row({
          id: 'longest_steady_effort',
          name: 'Longest steady effort',
          reference: { value: 20 },
          source: bestMetric('longest_steady_effort' satisfies WorkoutEffortMetric),
        }),
      ],
    },
    {
      id: 'mobility',
      name: 'Mobility',
      rows: [
        row({
          id: 'knee_to_wall',
          minimum: { value: 7 },
          name: 'Knee to wall',
          paired_source: latestMetric('knee_to_wall_right'),
          reference: { value: 11 },
          source: latestMetric('knee_to_wall_left'),
        }),
        row({
          id: 'sit_and_reach',
          minimum: { female: -4, male: -10.5 },
          name: 'Sit and reach',
          reference: { female: 5, male: -1.5 },
          source: latestMetric('sit_and_reach'),
          zero_at: -26,
        }),
        row({
          id: 'deep_squat',
          minimum: { value: 2 },
          name: 'Deep squat',
          reference: { value: 3 },
          source: latestMetric('deep_squat_score'),
        }),
        row({
          id: 'back_scratch',
          minimum: { female: -1.5, male: -8.5 },
          name: 'Back scratch',
          paired_source: latestMetric('back_scratch_right'),
          reference: { female: 2, male: -3 },
          source: latestMetric('back_scratch_left'),
          zero_at: -25,
        }),
        row({
          better: 'lower',
          id: 'heel_to_buttock',
          minimum: { value: 8 },
          name: 'Heel to buttock',
          paired_source: latestMetric('heel_to_buttock_right'),
          reference: { value: 5 },
          source: latestMetric('heel_to_buttock_left'),
        }),
      ],
    },
  ],
  description:
    "The tests of Andy Galpin's yearly fitness assessment that Aurboda can read today, and a mobility battery scored against published norms. Change any reference to suit you.",
  id: 'galpin',
  name: "Galpin's fitness assessment",
  source: 'Andy Galpin on the Huberman Lab guest series, episode 1 (2023)',
}

export const scorecardTemplates: readonly ScorecardTemplate[] = [galpin]
