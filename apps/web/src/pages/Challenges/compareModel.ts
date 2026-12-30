import {
  assessmentTotals,
  type ChallengeBreakdownItem,
  challengeBreakdownKind,
  type ChallengeSpec,
  type ChallengeStanding,
  formatSigned,
  SCORECARD_AREA_POINTS_CAP,
  type ScorecardDefinition,
  strengthScoreGroups,
} from '@aurboda/api-spec'

import { formatOneDecimal } from '../../utils/measures'
import { standingColor } from './member-colors'
import { strengthGroupName } from './spec-form'

export interface CompareMember {
  color: string
  isYou: boolean
  key: string
  name: string
}

export interface CompareCell {
  /** Points above what a test counts with at most. */
  capped: boolean
  /** Null without a start value to measure it from. */
  gain: number | null
  points: number | null
  topGain: boolean
  topPoints: boolean
}

export interface CompareRow {
  /** In the order of the members. */
  cells: CompareCell[]
  id: string
  name: string
}

export interface CompareSection {
  /** The area the rows belong to; none for muscle groups. */
  head?: CompareRow
  id: string
  rows: CompareRow[]
}

export interface CompareTableModel {
  members: CompareMember[]
  sections: CompareSection[]
}

type CellValue = Pick<CompareCell, 'capped' | 'gain' | 'points'>

const NO_RESULT: CellValue = { capped: false, gain: null, points: null }

const oneDecimal = (value: number): number => Math.round(value * 10) / 10

const cellValue = (item: ChallengeBreakdownItem | undefined, cap: number): CellValue => {
  if (!item || item.current === null) return NO_RESULT
  const counted = (points: number) => Math.min(points, cap)
  return {
    capped: item.current > cap,
    gain: item.baseline === null ? null : oneDecimal(counted(item.current) - counted(item.baseline)),
    points: oneDecimal(item.current),
  }
}

/** The highest of the values when it is above 0 and not everybody's. */
const topOf = (values: (number | null)[]): number | undefined => {
  const top = Math.max(...values.map((v) => v ?? 0))
  return top > 0 && values.some((v) => v !== top) ? top : undefined
}

const compareRow = (id: string, name: string, values: CellValue[]): CompareRow => {
  const topPoints = topOf(values.map((v) => v.points))
  const topGain = topOf(values.map((v) => v.gain))
  return {
    cells: values.map((v) => ({
      ...v,
      topGain: v.gain !== null && v.gain === topGain,
      topPoints: v.points !== null && v.points === topPoints,
    })),
    id,
    name,
  }
}

type Breakdowns = Map<string, ChallengeBreakdownItem>[]

const assessmentSections = (definition: ScorecardDefinition, breakdowns: Breakdowns): CompareSection[] => {
  const totals = breakdowns.map((items) => assessmentTotals(definition, [...items.values()]))
  return definition.areas.flatMap((area) => {
    const tests = area.rows.filter((row) => row.reference)
    if (tests.length === 0) return []
    const areaValues = totals.map(({ areas }): CellValue => {
      const total = areas.find((a) => a.id === area.id)
      return total && total.points !== null
        ? { capped: false, gain: oneDecimal(total.gain), points: Math.round(total.points) }
        : NO_RESULT
    })
    return [
      {
        head: compareRow(area.id, area.name, areaValues),
        id: area.id,
        rows: tests.map((row) =>
          compareRow(
            row.id,
            row.name,
            breakdowns.map((items) => cellValue(items.get(row.id), SCORECARD_AREA_POINTS_CAP)),
          ),
        ),
      },
    ]
  })
}

const groupSections = (breakdowns: Breakdowns): CompareSection[] => [
  {
    id: 'groups',
    rows: strengthScoreGroups.map((group) =>
      compareRow(
        group,
        strengthGroupName(group),
        breakdowns.map((items) => cellValue(items.get(group), Infinity)),
      ),
    ),
  },
]

const hasResult = (row: CompareRow): boolean => row.cells.some((cell) => cell.points !== null)

/**
 * The members of a challenge side by side, on each test or muscle group. `standings` come in leaderboard
 * order; `you` is the viewer's own profile address. Null when there is nothing to compare.
 */
export const compareTable = (
  spec: ChallengeSpec,
  standings: readonly ChallengeStanding[],
  you: string | undefined,
): CompareTableModel | null => {
  const kind = challengeBreakdownKind(spec)
  if (!kind) return null
  const entries = standings
    .map((standing, i) => ({
      items: new Map((standing.breakdown ?? []).map((item) => [item.id, item])),
      member: {
        color: standingColor(standing, i),
        isYou: standing.identity_base_url === you,
        key: standing.identity_base_url,
        name: standing.display_name,
      },
    }))
    .toSorted((a, b) => Number(b.member.isYou) - Number(a.member.isYou))
  const breakdowns = entries.map((entry) => entry.items)
  const sections = spec.scorecard ? assessmentSections(spec.scorecard, breakdowns) : groupSections(breakdowns)
  return sections.some((section) => section.rows.some(hasResult))
    ? { members: entries.map((entry) => entry.member), sections }
    : null
}

const differs = (row: CompareRow): boolean =>
  hasResult(row) &&
  row.cells.some((cell) => cell.points !== row.cells[0].points || (cell.gain !== null && cell.gain !== 0))

/** Only the rows where the members stand apart or somebody moved. */
export const differencesOnly = (sections: readonly CompareSection[]): CompareSection[] =>
  sections
    .map((section) => ({ ...section, rows: section.rows.filter(differs) }))
    .filter((section) => section.rows.length > 0)

export interface CellText {
  gain?: string
  note?: string
  points: string
}

export const cellText = ({ capped, gain, points }: CompareCell): CellText => {
  if (points === null) return { points: '—' }
  return {
    points: formatOneDecimal(points),
    ...(gain === null ? {} : { gain: gain === 0 ? '±0' : formatSigned(gain) }),
    ...(capped ? { note: `counts as ${SCORECARD_AREA_POINTS_CAP}` } : {}),
  }
}
