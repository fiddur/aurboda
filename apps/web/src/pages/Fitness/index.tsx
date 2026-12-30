import type {
  MetricCatalogEntry,
  Scorecard,
  ScorecardComputedArea,
  ScorecardComputedRow,
  ScorecardTemplate,
} from '@aurboda/api-spec'

import { useLocation } from 'preact-iso'
import { useEffect, useState } from 'preact/hooks'

import { assessmentChallengeLinks } from '../../components/challengePrefill'
import { ChartMenu } from '../../components/charts/ChartMenu'
import { SCORE_CHART_PERIODS } from '../../components/charts/scoreChart'
import { scoreChartMenu } from '../../components/charts/scoreChartMenu'
import { TrendLineChart } from '../../components/charts/TrendLineChart'
import { ConfirmButton } from '../../components/ConfirmButton'
import { UndoBar } from '../../components/UndoBar'
import { CHART_PRIMARY } from '../../theme'
import { newWidgetId } from '../../utils/widget-id'
import {
  areaScoreLabel,
  type BarView,
  hasTests,
  leftNotice,
  missingNotices,
  type RowAction,
  type RowHowTo,
  rowHowTo,
  rowNameHref,
  rowView,
  scoreSummary,
  type SidesView,
  templateAreas,
} from './fitnessModel'
import {
  FITNESS_SCORE_METRIC,
  useDeleteScorecard,
  useFitnessScoreHistory,
  useMetricCatalogEntries,
  useRestoreScorecard,
  useScorecard,
  useScorecardTemplates,
  useSetScorecard,
} from './queries'
import './style.scss'

const INTRO =
  'A fitness scorecard gathers your fitness tests in one place. Each test reads a result Aurboda already has, a measurement or a set from a strength session, and scores it against a level to reach: 100 points means reasonably fit for that test.'

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : 'Something went wrong. Please try again.'

const TemplateCard = ({ template }: { template: ScorecardTemplate }) => {
  const save = useSetScorecard()
  return (
    <section class="fitness-card fitness-template">
      <h2>{template.name}</h2>
      <p>{template.description}</p>
      <p class="fitness-muted">{template.source}</p>
      <ul class="fitness-template-areas">
        {templateAreas(template).map((a) => (
          <li key={a.name}>
            <strong>{a.name}</strong>: {a.tests}
          </li>
        ))}
      </ul>
      <button
        type="button"
        class="btn-primary"
        disabled={save.isPending}
        onClick={() => save.mutate({ areas: template.areas, name: template.name })}
      >
        {save.isPending ? 'Setting up…' : 'Use this scorecard'}
      </button>
      {save.isError && <p class="error">{errorText(save.error)}</p>}
    </section>
  )
}

const RestoreCard = () => {
  const restore = useRestoreScorecard()
  return (
    <section class="fitness-card fitness-restore">
      <p>You deleted your scorecard.</p>
      <button
        type="button"
        class="btn-secondary"
        disabled={restore.isPending}
        onClick={() => restore.mutate()}
      >
        {restore.isPending ? 'Restoring…' : 'Restore it'}
      </button>
      {restore.isError && <p class="error">{errorText(restore.error)}</p>}
    </section>
  )
}

const BuildYourOwn = () => {
  const save = useSetScorecard()
  const { route } = useLocation()
  return (
    <section class="fitness-card fitness-template">
      <h2>Or build your own</h2>
      <button
        type="button"
        class="btn-secondary"
        disabled={save.isPending}
        onClick={() =>
          save.mutate(
            { areas: [], name: 'My fitness scorecard' },
            { onSuccess: () => route('/fitness/edit') },
          )
        }
      >
        {save.isPending ? 'Setting up…' : 'Start with an empty scorecard'}
      </button>
      {save.isError && <p class="error">{errorText(save.error)}</p>}
    </section>
  )
}

const NoScorecard = ({ restorable }: { restorable: boolean }) => {
  const templates = useScorecardTemplates()
  return (
    <>
      <h1>Fitness</h1>
      <p>{INTRO}</p>
      {restorable && <RestoreCard />}
      {templates.isLoading && <p class="loading">Loading...</p>}
      {templates.isError && <p class="error">Failed to load the scorecard templates</p>}
      {templates.data?.map((t) => (
        <TemplateCard key={t.id} template={t} />
      ))}
      {templates.isSuccess && <BuildYourOwn />}
    </>
  )
}

const ScoreCard = ({ scorecard }: { scorecard: Scorecard }) => {
  const summary = scoreSummary(scorecard)
  return (
    <section class="fitness-card fitness-score">
      {summary.value !== null && <div class="fitness-score-value">{summary.value}</div>}
      <div>
        <div class="fitness-score-label">{summary.label}</div>
        <p class="fitness-muted">{summary.detail}</p>
      </div>
    </section>
  )
}

const Notices = ({ scorecard }: { scorecard: Scorecard }) => {
  const missing = missingNotices(scorecard)
  const left = leftNotice(scorecard)
  return (
    <>
      {missing.length > 0 && (
        <div class="fitness-notice">
          {missing.map((n) => (
            <p key={n.href}>
              <a href={n.href}>{n.link}</a>
              {n.rest}
            </p>
          ))}
        </div>
      )}
      {left && (
        <div class="fitness-notice">
          <p>{left}</p>
        </div>
      )}
    </>
  )
}

const PointsBar = ({ bar }: { bar: BarView }) => (
  <div class="fitness-bar" aria-hidden="true">
    <div class="fitness-bar-track">
      <div class="fitness-bar-fill" style={{ width: `${bar.fillPercent}%` }} />
      {bar.ticks.map((t) => (
        <div
          key={t.kind}
          class={`fitness-bar-tick fitness-bar-tick--${t.kind}`}
          style={{ left: `${t.percent}%` }}
        >
          <span class="fitness-bar-tick-label">{t.label}</span>
        </div>
      ))}
    </div>
  </div>
)

const Actions = ({ actions }: { actions: RowAction[] }) => (
  <>
    {actions.map((a) => (
      <a key={a.href} href={a.href} class="fitness-pill fitness-pill--action">
        {a.label}
      </a>
    ))}
  </>
)

const Sides = ({ sides }: { sides: SidesView }) => (
  <p class="fitness-muted">
    {sides.sides.map((s, i) => (
      <span key={s.text}>
        {i > 0 && ' · '}
        {s.href ? <a href={s.href}>{s.text}</a> : s.text}
      </span>
    ))}
    {sides.apart && ` · ${sides.apart}`}
  </p>
)

const HowTo = ({ howTo }: { howTo: RowHowTo }) => (
  <details class="fitness-howto">
    <summary>How to measure</summary>
    {howTo.paragraphs.map((paragraph, index) => (
      <p key={index}>{paragraph}</p>
    ))}
    {howTo.mirrored && <p>For the right side, the same with right and left swapped.</p>}
    {howTo.links.length > 0 && (
      <ul>
        {howTo.links.map((link) => (
          <li key={link.url}>
            <a href={link.url} target="_blank" rel="noopener noreferrer">
              {link.label}
            </a>
          </li>
        ))}
      </ul>
    )}
  </details>
)

const Row = ({
  entries,
  now,
  row,
}: {
  entries: MetricCatalogEntry[]
  now: Date
  row: ScorecardComputedRow
}) => {
  const view = rowView(row, now)
  const howTo = rowHowTo(row, entries)
  const href = rowNameHref(row)
  return (
    <li class="fitness-row" id={`test-${row.id}`}>
      <div class="fitness-row-head">
        <span class="fitness-row-name">{href ? <a href={href}>{row.name}</a> : row.name}</span>
        <span class="fitness-row-end">
          {view.kind === 'value' && (
            <>
              <span class="fitness-row-value">{view.value}</span>
              {view.pill && (
                <span class={`fitness-pill${view.pill.warning ? ' fitness-pill--warning' : ''}`}>
                  {view.pill.text}
                </span>
              )}
            </>
          )}
          {view.kind === 'expired' && (
            <>
              <span class="fitness-row-value fitness-muted">{view.value}</span>
              <span class="fitness-pill fitness-pill--warning">Retest</span>
            </>
          )}
          {view.kind === 'empty' && <Actions actions={view.actions} />}
        </span>
      </div>
      {view.kind !== 'empty' && view.sides && <Sides sides={view.sides} />}
      <p class="fitness-muted">{view.line}</p>
      {view.kind === 'value' && view.bar && <PointsBar bar={view.bar} />}
      {view.kind !== 'empty' && (
        <div class="fitness-row-actions">
          <Actions actions={view.actions} />
        </div>
      )}
      {howTo && <HowTo howTo={howTo} />}
    </li>
  )
}

const AreaSection = ({
  area,
  entries,
  now,
}: {
  area: ScorecardComputedArea
  entries: MetricCatalogEntry[]
  now: Date
}) => (
  <section class="fitness-card fitness-area">
    <div class="fitness-area-head">
      <h2>{area.name}</h2>
      <span class={area.score === undefined ? 'fitness-muted' : 'fitness-area-score'}>
        {areaScoreLabel(area.score)}
      </span>
    </div>
    <ul class="fitness-rows">
      {area.rows.map((r) => (
        <Row key={r.id} entries={entries} now={now} row={r} />
      ))}
    </ul>
  </section>
)

const HistoryMenu = ({ days }: { days: number }) => {
  const menu = scoreChartMenu(FITNESS_SCORE_METRIC, days)
  return (
    <ChartMenu
      exploreHref={menu.exploreHref}
      extraLinks={assessmentChallengeLinks}
      widget={(title) => menu.widget(title, newWidgetId())}
      goalHref={menu.goalHref}
      extraWidgets={[
        { label: 'Add sparkline card', widget: (title) => menu.sparkline(title, newWidgetId()) },
      ]}
    />
  )
}

const History = () => {
  const [days, setDays] = useState(SCORE_CHART_PERIODS[0].value)
  const query = useFitnessScoreHistory(days)
  const data = query.data ?? []
  return (
    <section class="fitness-card fitness-history">
      <div class="fitness-history-head">
        <h2>Fitness score over time</h2>
        <div class="fitness-history-controls">
          <select
            aria-label="Period"
            value={days}
            onChange={(e) => setDays(Number((e.target as HTMLSelectElement).value))}
          >
            {SCORE_CHART_PERIODS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <HistoryMenu days={days} />
        </div>
      </div>
      {query.isLoading && <p class="loading">Loading...</p>}
      {query.isError && <p class="error">Failed to load the fitness score history</p>}
      {query.isSuccess &&
        (data.length < 2 ? (
          <p class="fitness-muted">
            Not enough history yet. The score is stored once a day; a new or changed scorecard shows here
            within five minutes.
          </p>
        ) : (
          <>
            <TrendLineChart data={data} color={CHART_PRIMARY} height={220} />
            <p class="fitness-muted">
              Each point is the score at the end of that day, by the scorecard as it is now.
            </p>
          </>
        ))}
    </section>
  )
}

const WithScorecard = ({ onDeleted, scorecard }: { onDeleted: () => void; scorecard: Scorecard }) => {
  const remove = useDeleteScorecard()
  const entries = useMetricCatalogEntries()
  const now = new Date()
  return (
    <>
      <header class="fitness-header">
        <div class="fitness-title-row">
          <h1>{scorecard.name}</h1>
          <a href="/fitness/edit" class="btn-secondary">
            Edit
          </a>
        </div>
        <p class="fitness-muted">100 points on a test is the level this scorecard calls reasonably fit.</p>
      </header>
      {hasTests(scorecard) ? (
        <>
          <ScoreCard scorecard={scorecard} />
          <Notices scorecard={scorecard} />
          {scorecard.areas.map((a) => (
            <AreaSection key={a.id} area={a} entries={entries} now={now} />
          ))}
          <History />
        </>
      ) : (
        <section class="fitness-card fitness-empty">
          <p>This scorecard has no tests yet.</p>
          <a href="/fitness/edit" class="btn-primary">
            Add tests
          </a>
        </section>
      )}
      <div class="fitness-actions">
        <ConfirmButton
          label="Delete scorecard"
          confirmMessage="Delete this scorecard?"
          isPending={remove.isPending}
          pendingLabel="Deleting…"
          onConfirm={() => remove.mutate(undefined, { onSuccess: onDeleted })}
        />
        {remove.isError && <p class="error">{errorText(remove.error)}</p>}
      </div>
    </>
  )
}

/** The fitness scorecard: one score from the user's fitness tests, or the templates to start one from. */
export function Fitness() {
  const query = useScorecard()
  const restore = useRestoreScorecard()
  const [undo, setUndo] = useState(false)
  const showUndo = undo && !query.data?.scorecard
  const hasScorecard = Boolean(query.data?.scorecard)
  useEffect(() => {
    const id = window.location.hash.slice(1)
    if (!hasScorecard || !id.startsWith('test-')) return
    document.getElementById(id)?.scrollIntoView({ block: 'start' })
  }, [hasScorecard])
  return (
    <div class="page fitness-page">
      {showUndo && (
        <UndoBar
          message="Scorecard deleted."
          onUndo={() => restore.mutateAsync()}
          onClose={() => setUndo(false)}
        />
      )}
      {query.isLoading && <p class="loading">Loading...</p>}
      {query.isError && <p class="error">Failed to load the fitness scorecard</p>}
      {query.data &&
        (query.data.scorecard ? (
          <WithScorecard scorecard={query.data.scorecard} onDeleted={() => setUndo(true)} />
        ) : (
          <NoScorecard restorable={query.data.restorable && !showUndo} />
        ))}
    </div>
  )
}
