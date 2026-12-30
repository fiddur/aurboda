import type { ChallengeSpec, ChallengeStanding } from '@aurboda/api-spec'

import { useMemo, useState } from 'preact/hooks'

import { useMediaQuery } from '../../components/useMediaQuery'
import {
  cellText,
  type CompareCell,
  type CompareRow,
  type CompareSection,
  compareTable,
  differencesOnly,
} from './compareModel'

const FIRST_MEMBERS = 8
const OPEN_AREAS_QUERY = '(min-width: 768px)'

const Hidden = ({ text }: { text: string }) => <span class="challenge-visually-hidden"> {text}</span>

const Cell = ({ cell }: { cell: CompareCell }) => {
  const { gain, note, points } = cellText(cell)
  return (
    <td>
      <span class={`challenge-compare-points${cell.topPoints ? ' is-top' : ''}`}>{points}</span>
      {cell.topPoints && <Hidden text="highest" />}
      {gain && (
        <>
          {' '}
          <span class={`challenge-compare-gain${cell.topGain ? ' is-top' : ''}`}>{gain}</span>
          {cell.topGain && <Hidden text="largest gain" />}
        </>
      )}
      {note && <span class="challenge-compare-note">{note}</span>}
    </td>
  )
}

const Cells = ({ count, row }: { count: number; row: CompareRow }) => (
  <>
    {row.cells.slice(0, count).map((cell, i) => (
      <Cell key={i} cell={cell} />
    ))}
  </>
)

const Section = ({
  members,
  onToggle,
  open,
  section: { head, rows },
}: {
  members: number
  onToggle: () => void
  open: boolean
  section: CompareSection
}) => (
  <tbody>
    {head && (
      <tr class="challenge-compare-area">
        <th scope="rowgroup">
          <button type="button" aria-expanded={open} onClick={onToggle}>
            <span class="challenge-compare-arrow" aria-hidden="true">
              ›
            </span>
            {head.name}
          </button>
        </th>
        <Cells count={members} row={head} />
      </tr>
    )}
    {(open || !head) &&
      rows.map((row) => (
        <tr key={row.id}>
          <th scope="row">{row.name}</th>
          <Cells count={members} row={row} />
        </tr>
      ))}
  </tbody>
)

/** The members side by side on each test of the scorecard, or each muscle group of the strength score. */
export function CompareTable({
  spec,
  standings,
  you,
}: {
  spec: ChallengeSpec
  standings: ChallengeStanding[]
  you: string | undefined
}) {
  const table = useMemo(() => compareTable(spec, standings, you), [spec, standings, you])
  const openByDefault = useMediaQuery(OPEN_AREAS_QUERY)
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set())
  const [differences, setDifferences] = useState(false)
  const [allMembers, setAllMembers] = useState(false)
  if (!table) return null

  const members = allMembers ? table.members : table.members.slice(0, FIRST_MEMBERS)
  const sections = differences ? differencesOnly(table.sections) : table.sections
  const toggle = (id: string) =>
    setToggled((ids) => new Set(ids.has(id) ? [...ids].filter((i) => i !== id) : [...ids, id]))

  return (
    <section class="challenge-compare">
      <div class="challenge-compare-head">
        <h2>Compare</h2>
        <div class="segmented" role="group" aria-label="Rows">
          {[false, true].map((only) => (
            <button
              key={String(only)}
              type="button"
              class={`segmented-item${only === differences ? ' active' : ''}`}
              aria-pressed={only === differences}
              onClick={() => setDifferences(only)}
            >
              {only ? 'Differences' : 'All'}
            </button>
          ))}
        </div>
      </div>
      {sections.length === 0 ? (
        <p class="public-muted">No differences.</p>
      ) : (
        <div class="challenge-compare-scroll" role="region" aria-label="Compare" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">{spec.scorecard ? 'Test' : 'Muscle group'}</th>
                {members.map((member) => (
                  <th key={member.key} scope="col">
                    <span
                      aria-hidden="true"
                      class="challenge-member-color"
                      style={{ background: member.color }}
                    />
                    {member.isYou ? 'You' : member.name}
                  </th>
                ))}
              </tr>
            </thead>
            {sections.map((section) => (
              <Section
                key={section.id}
                members={members.length}
                onToggle={() => toggle(section.id)}
                open={openByDefault !== toggled.has(section.id)}
                section={section}
              />
            ))}
          </table>
        </div>
      )}
      {members.length < table.members.length && (
        <button type="button" class="btn-secondary" onClick={() => setAllMembers(true)}>
          Show all {table.members.length}
        </button>
      )}
      {spec.scorecard && (
        <p class="challenge-compare-foot">
          A gain is the average over an area&rsquo;s tests, then over the areas. A test without two results
          counts as no gain.
        </p>
      )}
    </section>
  )
}
