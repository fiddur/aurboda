import type { FitnessScorecardWidgetData } from '@aurboda/api-spec'

import { fitnessScorecardWidgetData } from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'

import { fetchScorecard } from '../../state/api'
import {
  type AreaLine,
  areaLines,
  emptyState,
  type FitnessScorecardCardConfig,
  fitnessScorecardTakesFullRow,
  fitnessScorecardTitle,
  scoreLine,
  type TestLine,
} from './fitnessScorecard'
import './FitnessScorecardWidget.css'

function Test({ test }: { test: TestLine }) {
  return (
    <li class="fitness-widget-test">
      <span class="fitness-widget-name">{test.name}</span>
      {test.kind === 'value' ? (
        <span class="fitness-widget-result">
          <span>{test.value}</span>
          {test.points !== null && <span class="fitness-widget-pill">{test.points}</span>}
        </span>
      ) : (
        <span class="fitness-widget-muted">{test.kind === 'expired' ? 'Retest' : '–'}</span>
      )}
    </li>
  )
}

function Area({ area }: { area: AreaLine }) {
  return (
    <li class="fitness-widget-area">
      <div class="fitness-widget-area-line">
        <span class="fitness-widget-name">{area.name}</span>
        {area.score === null ? (
          <span class="fitness-widget-muted">no score yet</span>
        ) : (
          <strong>{area.score}</strong>
        )}
      </div>
      {area.tests && area.tests.length > 0 && (
        <ul class="fitness-widget-tests">
          {area.tests.map((test) => (
            <Test key={test.id} test={test} />
          ))}
        </ul>
      )}
    </li>
  )
}

function Body({ data, owner }: { data: FitnessScorecardWidgetData | null; owner: boolean }) {
  if (!data) {
    const empty = emptyState(owner)
    return (
      <div class="fitness-widget-empty">
        <span class="no-data">{empty.text}</span>
        {empty.link && <a href={empty.link.href}>{empty.link.text}</a>}
      </div>
    )
  }
  const score = scoreLine(data)
  const areas = areaLines(data)
  return (
    <>
      <div class="fitness-widget-score">
        {score.score === null ? (
          <span class="fitness-widget-muted">No score yet</span>
        ) : (
          <span class="fitness-widget-score-value">{score.score}</span>
        )}
        <span class="fitness-widget-score-text">
          <span>Fitness score</span>
          <span class="fitness-widget-muted">{score.areas}</span>
        </span>
      </div>
      {areas.length > 0 && (
        <ul class="fitness-widget-areas">
          {areas.map((area) => (
            <Area key={area.id} area={area} />
          ))}
        </ul>
      )}
    </>
  )
}

interface FitnessScorecardViewProps {
  config: FitnessScorecardCardConfig
  data: FitnessScorecardWidgetData | null
  owner: boolean
  loading?: boolean
  note?: string
}

export function FitnessScorecardView({
  config,
  data,
  owner,
  loading = false,
  note,
}: FitnessScorecardViewProps) {
  const title = fitnessScorecardTitle(config, data)
  return (
    <div
      class={
        fitnessScorecardTakesFullRow(config)
          ? 'chart-widget fitness-widget fitness-widget--wide'
          : 'chart-widget fitness-widget'
      }
    >
      <div class="chart-widget-header">
        <h4>{owner ? <a href="/fitness">{title}</a> : title}</h4>
      </div>
      {note && <p class="fitness-widget-note">{note}</p>}
      {loading ? <div class="chart-loading">Loading...</div> : <Body data={data} owner={owner} />}
    </div>
  )
}

export function FitnessScorecardWidget({
  config,
  note,
}: {
  config: FitnessScorecardCardConfig
  note?: string
}) {
  const query = useQuery({ queryFn: fetchScorecard, queryKey: ['scorecard'], staleTime: 5 * 60 * 1000 })
  const scorecard = query.data?.scorecard ?? null
  return (
    <FitnessScorecardView
      config={config}
      data={scorecard ? fitnessScorecardWidgetData(scorecard, config.show ?? 'areas') : null}
      loading={query.isLoading}
      note={note}
      owner
    />
  )
}
