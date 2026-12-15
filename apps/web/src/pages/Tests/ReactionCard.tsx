import {
  type ReactionInput,
  type ReactionMetricBase,
  reactionMetricBases,
  reactionMetricName,
} from '@aurboda/api-spec'
import { useState } from 'preact/hooks'

import { useMediaQuery } from '../../components/useMediaQuery'
import { ReactionRun } from './ReactionRun'
import { RunHistory } from './RunHistory'
import { TestChart } from './TestChart'
import { defaultReactionInput, reactionInputLabel, reactionMeasureLabel, reactionRunRow } from './testRunView'

export function ReactionCard() {
  const coarse = useMediaQuery('(any-pointer: coarse)')
  const [chosen, setChosen] = useState<ReactionInput | null>(null)
  const [running, setRunning] = useState<ReactionInput | null>(null)
  const [measure, setMeasure] = useState<ReactionMetricBase>('reaction_time_median_ms')
  const input = chosen ?? defaultReactionInput(coarse)

  return (
    <section class="tests-card">
      <h2>Reaction time</h2>
      <p>
        Three minutes. A circle appears after a wait of 1 to 4 seconds: respond as soon as you see it.
        Responding before it appears is a false start, and slower than 500 ms is a lapse. Keyboard and touch
        runs are kept apart, since they are not comparable.
      </p>
      <fieldset class="tests-input">
        <legend>Respond with</legend>
        {(['keyboard', 'touch'] as const).map((option) => (
          <label key={option}>
            <input
              type="radio"
              name="reaction-input"
              value={option}
              checked={input === option}
              onChange={() => setChosen(option)}
            />{' '}
            {option === 'keyboard' ? 'Keyboard (space bar)' : reactionInputLabel(option)}
          </label>
        ))}
      </fieldset>
      <button type="button" class="btn-primary" onClick={() => setRunning(input)}>
        Start
      </button>

      <TestChart
        metric={reactionMetricName(measure, input)}
        title={`Over time (${reactionInputLabel(input).toLowerCase()})`}
        controls={
          <select
            aria-label="Measure"
            value={measure}
            onChange={(e) => setMeasure((e.target as HTMLSelectElement).value as ReactionMetricBase)}
          >
            {reactionMetricBases.map((base) => (
              <option key={base} value={base}>
                {reactionMeasureLabel(base)}
              </option>
            ))}
          </select>
        }
      />

      <RunHistory
        protocol="reaction-v1"
        row={(run, now) => {
          const row = reactionRunRow(run, now)
          return (
            <>
              <span class="tests-run-when">
                {row.when} · {row.input}
              </span>
              <strong class="tests-run-median">{row.median}</strong>
              <span class="tests-muted">
                {row.lapses} · {row.false_starts}
              </span>
              <span class="tests-muted tests-run-device">{row.device}</span>
            </>
          )
        }}
        deletedRow={(run, now) => {
          const row = reactionRunRow(run, now)
          return (
            <>
              {row.when} · {row.input} · <strong>{row.median}</strong>
            </>
          )
        }}
      />

      {running && <ReactionRun input={running} onClose={() => setRunning(null)} />}
    </section>
  )
}
