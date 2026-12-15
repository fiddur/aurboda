const MIN_FRAMES = 10

/** The screen refresh rate from `requestAnimationFrame` timestamps: the median frame interval in Hz, rounded. */
export const refreshRateHz = (frameTimes: readonly number[]): number | null => {
  if (frameTimes.length < MIN_FRAMES) return null
  const intervals = frameTimes
    .slice(1)
    .map((time, i) => time - frameTimes[i]!)
    .sort((a, b) => a - b)
  const middle = Math.floor(intervals.length / 2)
  const median =
    intervals.length % 2 === 1 ? intervals[middle]! : (intervals[middle - 1]! + intervals[middle]!) / 2
  if (!(median > 0)) return null
  const hz = Math.round(1000 / median)
  return hz > 0 && hz <= 1000 ? hz : null
}
