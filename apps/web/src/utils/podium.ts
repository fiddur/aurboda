/** The medal a final rank earns, on the challenge page's leaderboard and in the feed's completion post. */
export const podiumMedal = (rank: number): string | null =>
  rank === 1 ? '🏆' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : null
