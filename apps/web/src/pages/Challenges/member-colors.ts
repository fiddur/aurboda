import { CHALLENGE_MEMBER_COLORS } from '../../theme'

const LIGHTEN_PERCENT = 35

const hex2 = (n: number): string => n.toString(16).padStart(2, '0')

/** Integer arithmetic so the Kotlin twin rounds identically. */
const towardWhite = (channel: number): number =>
  Math.floor((channel * (100 - LIGHTEN_PERCENT) + 255 * LIGHTEN_PERCENT + 50) / 100)

const lighten = (color: string): string =>
  `#${[1, 3, 5].map((i) => hex2(towardWhite(Number.parseInt(color.slice(i, i + 2), 16)))).join('')}`

/**
 * The palette, then the same hues lightened for the next round of members, then
 * around again, so a ninth member does not share the first one's colour. Mirrored by
 * `challengeMemberColor` in `apps/android/.../widget/ChallengeWidgetModel.kt` — change both together.
 */
export const memberColor = (index: number): string => {
  const base = CHALLENGE_MEMBER_COLORS[index % CHALLENGE_MEMBER_COLORS.length]
  return Math.floor(index / CHALLENGE_MEMBER_COLORS.length) % 2 === 1 ? lighten(base) : base
}

/** A member keeps one colour as places change: by joining order, or by rank from a host that predates it. */
export const standingColor = (standing: { join_order?: number }, rankIndex: number): string =>
  memberColor(standing.join_order ?? rankIndex)
