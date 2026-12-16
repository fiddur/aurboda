import {
  isAllTime,
  MEDIA_PRESETS,
  type MediaPeriod,
  type MediaPreset,
  reachesToday,
  shiftPeriod,
  toLocalDate,
  windowOf,
  periodLabel,
} from './mediaPeriod'
import '../../components/PeriodSwitcher.css'

export const PeriodControls = ({
  period,
  now,
  onChange,
}: {
  period: MediaPeriod
  now: Date
  onChange: (period: MediaPeriod) => void
}) => {
  const isCustom = !('preset' in period)
  const customFrom = (): MediaPeriod => {
    if (isCustom) return period
    const range = windowOf(isAllTime(period) ? { preset: '12m' } : period, now)
    return range
      ? { from: toLocalDate(range.start), to: toLocalDate(new Date(range.end.getTime() - 1)) }
      : period
  }
  const pick = (preset: MediaPreset) => onChange({ preset })
  const later = reachesToday(period, now)

  return (
    <div class="media-period">
      <div class="media-presets" role="group" aria-label="Period">
        {MEDIA_PRESETS.map((preset) => (
          <button
            key={preset.value}
            type="button"
            class="media-chip"
            aria-pressed={'preset' in period && period.preset === preset.value}
            onClick={() => pick(preset.value)}
          >
            {preset.label}
          </button>
        ))}
        <button
          type="button"
          class="media-chip"
          aria-pressed={isCustom}
          onClick={() => onChange(customFrom())}
        >
          Custom
        </button>
      </div>
      {isCustom && (
        <div class="media-custom">
          <label>
            From
            <input
              type="date"
              value={period.from}
              onChange={(e) => {
                const from = (e.target as HTMLInputElement).value
                if (from) onChange({ ...period, from })
              }}
            />
          </label>
          <label>
            To
            <input
              type="date"
              value={period.to}
              onChange={(e) => {
                const to = (e.target as HTMLInputElement).value
                if (to) onChange({ ...period, to })
              }}
            />
          </label>
        </div>
      )}
      <div class="period-switcher media-switcher">
        {!isAllTime(period) && (
          <button
            type="button"
            class="period-switcher-btn"
            aria-label="Earlier"
            title="Earlier"
            onClick={() => onChange(shiftPeriod(period, -1, now))}
          >
            ‹
          </button>
        )}
        <span class="period-switcher-label">{periodLabel(period, now)}</span>
        {!isAllTime(period) && (
          <button
            type="button"
            class="period-switcher-btn"
            aria-label="Later"
            title="Later"
            disabled={later}
            onClick={() => onChange(shiftPeriod(period, 1, now))}
          >
            ›
          </button>
        )}
      </div>
    </div>
  )
}
