import type { ControlDifference, ImpactBucket, ImpactControl, WindowEffect } from '@aurboda/api-spec'

import { impactControlSummary, impactEffectSummary } from '@aurboda/api-spec'

import type { BaselineData } from '../../state/api'

import { differenceTitle } from '../../pages/Correlations/effects'
import { extraMetricColor, IMPACT_METRICS, type ImpactExtra, type ImpactMetric } from './impactMetrics'
import { ImpactTimelineChart } from './ImpactTimelineChart'
import './ImpactFigure.css'

export interface ImpactFigureData {
  timeline: ImpactBucket[]
  hrv_effect: WindowEffect
  hr_effect: WindowEffect
  stress_effect: WindowEffect
  metric_effects?: Record<string, WindowEffect>
  occurrences: number
  control?: ImpactControl
}

const SUMMARY_LABELS: Record<ImpactMetric, string> = { hr: 'Heart rate', hrv: 'HRV', stress: 'Stress' }

const LEGEND_LABELS: Record<ImpactMetric, string> = {
  hr: 'Heart Rate',
  hrv: 'HRV (higher is generally better)',
  stress: 'Stress',
}

const controlLine = (key: string, label: string, difference: ControlDifference | undefined) => {
  const line = difference && impactControlSummary(label, difference)
  return (
    line && (
      <li key={`${key}-control`} title={differenceTitle(difference)}>
        {line}
      </li>
    )
  )
}

/**
 * The impact chart with its before → after effect lines and legend, as Analyze and an article show it;
 * with a control, its dashed line and how much the change differs from it.
 */
export function ImpactFigure({
  data,
  baseline,
  metrics = IMPACT_METRICS,
  extras = [],
}: {
  data: ImpactFigureData
  baseline?: BaselineData | null
  metrics?: readonly ImpactMetric[]
  extras?: readonly ImpactExtra[]
}) {
  const shown = IMPACT_METRICS.filter((m) => metrics.includes(m))
  const effects: Record<ImpactMetric, WindowEffect> = {
    hr: data.hr_effect,
    hrv: data.hrv_effect,
    stress: data.stress_effect,
  }
  const { control } = data
  return (
    <>
      <ImpactTimelineChart
        timeline={data.timeline}
        baseline={baseline}
        metrics={metrics}
        extras={extras}
        control={control?.timeline}
      />
      <ul class="impact-summary">
        {shown.map((m) => {
          const line = impactEffectSummary(SUMMARY_LABELS[m], effects[m], data.occurrences)
          return [
            line && <li key={m}>{line}</li>,
            controlLine(m, SUMMARY_LABELS[m], control?.[`${m}_difference`]),
          ]
        })}
        {extras.map(({ label, metric }) => {
          const effect = data.metric_effects?.[metric]
          const line = effect && impactEffectSummary(label, effect, data.occurrences)
          return [
            line && <li key={metric}>{line}</li>,
            controlLine(metric, label, control?.metric_differences?.[metric]),
          ]
        })}
        {control?.days === 0 && (
          <li class="impact-control-note">
            No nearby day without it had data for the same hours, so there is nothing to compare with.
          </li>
        )}
      </ul>
      <div class="impact-legend">
        {shown.map((m) => (
          <span key={m}>
            <span class={`impact-dot ${m}`} /> {LEGEND_LABELS[m]}
          </span>
        ))}
        {extras.map(({ label, metric }, i) => (
          <span key={metric}>
            <span class="impact-dot" style={{ background: extraMetricColor(i) }} /> {label}
          </span>
        ))}
        {control && (
          <span>
            <span class="impact-dash" /> Days without it, same hours
          </span>
        )}
        <span>
          <span class="impact-zone" /> Activity period
        </span>
      </div>
    </>
  )
}
