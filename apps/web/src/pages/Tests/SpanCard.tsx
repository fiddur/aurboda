import { SPAN_METRIC } from '@aurboda/api-spec'
import { useState } from 'preact/hooks'

import { RunHistory } from './RunHistory'
import { SpanRun } from './SpanRun'
import { TestChart } from './TestChart'
import { spanRunRow } from './testRunView'

export function SpanCard() {
  const [running, setRunning] = useState(false)

  return (
    <section class="tests-card">
      <h2>Memory span</h2>
      <p>
        Nine squares light up one at a time. Then tap them in the same order. It starts with two squares and
        adds one each time you get at least one of the two tries right, and ends after two misses at one
        length. Use touch or a mouse. It takes a few minutes.
      </p>
      <button type="button" class="btn-primary" onClick={() => setRunning(true)}>
        Start
      </button>

      <TestChart metric={SPAN_METRIC} title="Over time" />

      <RunHistory
        protocol="span-v1"
        row={(run, now) => {
          const row = spanRunRow(run, now)
          return (
            <>
              <span class="tests-run-when">
                {row.when} · {row.input}
              </span>
              <strong class="tests-run-median">{row.span}</strong>
              <span class="tests-muted">{row.tries}</span>
              <span class="tests-muted tests-run-device">{row.device}</span>
            </>
          )
        }}
        deletedRow={(run, now) => {
          const row = spanRunRow(run, now)
          return (
            <>
              {row.when} · {row.input} · <strong>{row.span}</strong>
            </>
          )
        }}
      />

      {running && <SpanRun onClose={() => setRunning(false)} />}
    </section>
  )
}
