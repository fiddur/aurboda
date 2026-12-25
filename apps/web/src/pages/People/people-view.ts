import type {
  FollowingActor,
  ImportantDate,
  KeptContactDate,
  Person,
  PersonDateKind,
  PersonDetail,
  PostMention,
} from '@aurboda/api-spec'

import { foldedIncludes, formatBirthDate, parseBirthDate, searchFold } from '@aurboda/api-spec'

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export const monthName = (month: number): string => MONTHS[month - 1] ?? ''

const pad = (n: number) => String(n).padStart(2, '0')

/** A local Date as YYYY-MM-DD. */
export const localDateKey = (date: Date): string =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

const dayNumber = (key: string): number => {
  const [y, m, d] = key.split('-').map(Number)
  return Date.UTC(y!, m! - 1, d!) / 86_400_000
}

/** Whole days from `today` to `date` (both YYYY-MM-DD). */
export const daysUntil = (date: string, today: string): number => dayNumber(date) - dayNumber(today)

/** "today", "tomorrow", "in 12 days"; "yesterday" and "N days ago" for the past. */
export const relativeDay = (date: string, today: string): string => {
  const days = daysUntil(date, today)
  if (days === 0) return 'today'
  if (days === 1) return 'tomorrow'
  if (days === -1) return 'yesterday'
  return days > 0 ? `in ${days} days` : `${-days} days ago`
}

/** "Tuesday 3 December". */
export const longDate = (date: string): string => {
  const [y, m, d] = date.split('-').map(Number)
  const weekday = WEEKDAYS[new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay()]
  return `${weekday} ${d} ${monthName(m!)}`
}

/** "turns 40" for a birthday, "15 years" otherwise; empty without a count. */
export const yearsPhrase = (kind: PersonDateKind, years: number | undefined): string => {
  if (years === undefined) return ''
  if (kind === 'birthday') return `turns ${years}`
  return years === 1 ? '1 year' : `${years} years`
}

/** The parts of an upcoming date: "Tuesday 3 December · in 12 days · turns 40". */
export const importantDateDetail = (date: ImportantDate, today: string): string =>
  [longDate(date.date), relativeDay(date.date, today), yearsPhrase(date.kind, date.years)]
    .filter(Boolean)
    .join(' · ')

/** What the list and the Timeline call an upcoming date: a birthday's own label, else "Anna: Wedding anniversary". */
export const importantDateTitle = (date: ImportantDate): string =>
  date.date_id === null ? date.label : `${date.person.name}: ${date.label}`

/** Each person's first upcoming date, by person id. */
export const nextDateByPerson = (dates: readonly ImportantDate[]): Map<string, ImportantDate> => {
  const next = new Map<string, ImportantDate>()
  for (const date of [...dates].sort((a, b) => a.date.localeCompare(b.date))) {
    if (!next.has(date.person.id)) next.set(date.person.id, date)
  }
  return next
}

export interface BirthdayForm {
  day: string
  month: string
  year: string
}

export const EMPTY_BIRTHDAY: BirthdayForm = { day: '', month: '', year: '' }

/** The form's fields from `YYYY-MM-DD` or `--MM-DD`. */
export const birthdayToForm = (birthDate: string | null | undefined): BirthdayForm => {
  const parsed = birthDate ? parseBirthDate(birthDate) : null
  if (!parsed) return EMPTY_BIRTHDAY
  return {
    day: String(parsed.day),
    month: String(parsed.month),
    year: parsed.year === null ? '' : String(parsed.year),
  }
}

/** The API value for the form: null when empty, `--MM-DD` without a year, or an error to show. */
export const formToBirthday = (form: BirthdayForm): { value: string | null } | { error: string } => {
  const day = form.day.trim()
  const month = form.month.trim()
  const year = form.year.trim()
  if (!day && !month && !year) return { value: null }
  if (!day || !month) return { error: 'Give both the day and the month, or neither.' }
  if (year && !/^\d{4}$/.test(year)) return { error: 'The year has four digits, like 1984.' }
  const value = formatBirthDate({ day: Number(day), month: Number(month), year: year ? Number(year) : null })
  return parseBirthDate(value) ? { value } : { error: 'That is not a real date.' }
}

/** "3 December", or "3 December 1984" with the year. */
export const birthdayLabel = (birthDate: string | null): string => {
  const parsed = birthDate ? parseBirthDate(birthDate) : null
  if (!parsed) return ''
  return `${parsed.day} ${monthName(parsed.month)}${parsed.year === null ? '' : ` ${parsed.year}`}`
}

/** "Birthday: the contact says 12 April 1990; yours is kept." */
export const keptDateText = ({ contact_date, label, own_date }: KeptContactDate): string => {
  const contact = contact_date === null ? 'has none' : `says ${birthdayLabel(contact_date)}`
  const own = own_date === null ? 'you removed it here, and it stays away' : 'yours is kept'
  return `${label}: the contact ${contact}; ${own}.`
}

const matches = (person: Pick<Person, 'name' | 'relationship' | 'actor'>, query: string): boolean => {
  const q = searchFold(query.trim())
  if (!q) return true
  return [person.name, person.relationship, person.actor?.handle].some((text) => foldedIncludes(text, q))
}

/** The people whose name, relationship or handle contains the query, ignoring case and accents. */
export const filterPeople = <T extends Pick<Person, 'name' | 'relationship' | 'actor'>>(
  people: readonly T[],
  query: string,
): T[] => people.filter((person) => matches(person, query))

/** A trimmed, non-empty name that no person (archived ones included) already has, ignoring case. */
export const newPersonName = (people: readonly Pick<Person, 'name'>[], typed: string): string | null => {
  const name = typed.trim()
  if (!name) return null
  const lower = name.toLowerCase()
  return people.some((p) => p.name.trim().toLowerCase() === lower) ? null : name
}

/** Followed accounts with a handle that no person has yet, so they can be added as one. */
export const followedWithoutProfile = (
  following: readonly FollowingActor[],
  people: readonly Pick<Person, 'actor'>[],
): FollowingActor[] => {
  const taken = new Set(people.flatMap((p) => (p.actor ? [p.actor.uri] : [])))
  return following.filter((f) => f.handle && !taken.has(f.actor_uri))
}

export interface WithPickerOptions {
  people: Person[]
  accounts: FollowingActor[]
}

/** What the With picker offers for a query: unchosen people, then followed accounts that have no profile yet. */
export const withPickerOptions = (
  people: readonly Person[],
  following: readonly FollowingActor[],
  chosen: readonly string[],
  query: string,
): WithPickerOptions => {
  const q = searchFold(query.trim())
  return {
    accounts: followedWithoutProfile(following, people).filter(
      (f) => !q || [f.handle, f.display_name].some((text) => foldedIncludes(text, q)),
    ),
    people: filterPeople(
      people.filter((p) => !chosen.includes(p.id)),
      query,
    ),
  }
}

/** The name for a new person made from a followed account. */
export const nameForAccount = (account: Pick<FollowingActor, 'display_name' | 'handle'>): string =>
  account.display_name?.trim() || (account.handle ?? '').replace(/^@/, '').split('@')[0] || 'New person'

export interface MentionCandidate {
  id: string
  name: string
  handle: string
  actor_uri: string
}

/** The people an activity was with who have a fediverse handle: the only ones a share can mention. */
export const mentionCandidates = (
  activityPeople: readonly { id: string }[] | undefined,
  people: readonly Person[],
): MentionCandidate[] =>
  (activityPeople ?? []).flatMap(({ id }) => {
    const person = people.find((p) => p.id === id)
    const actor = person?.actor
    if (!person || !actor) return []
    return [{ actor_uri: actor.uri, handle: actor.handle ?? actor.uri, id: person.id, name: person.name }]
  })

/** A fresh share mentions nobody; an edit starts from whom the post already mentions. */
export const initialMentions = (
  candidates: readonly MentionCandidate[],
  postMentions: readonly PostMention[] | undefined,
  editing: boolean,
): string[] => {
  if (!editing) return []
  const uris = new Set((postMentions ?? []).map((m) => m.actor_uri))
  return candidates.filter((c) => uris.has(c.actor_uri)).map((c) => c.id)
}

/** The Analyze link for the time spent with one person. */
export const timeWithHref = (personId: string): string =>
  `/correlations?tab=explore&mode=continuous&trigger=people:${encodeURIComponent(personId)}`

export interface DateForm {
  label: string
  kind: PersonDateKind
  day: string
  month: string
  year: string
  notify: string
}

export const EMPTY_DATE_FORM: DateForm = {
  day: '',
  kind: 'anniversary',
  label: '',
  month: '',
  notify: '',
  year: '',
}

export const dateToForm = (date: {
  label: string
  kind: PersonDateKind
  day: number
  month: number
  year: number | null
  notify_days_before: number | null
}): DateForm => ({
  day: String(date.day),
  kind: date.kind,
  label: date.label,
  month: String(date.month),
  notify: date.notify_days_before === null ? '' : String(date.notify_days_before),
  year: date.year === null ? '' : String(date.year),
})

/** "remind me N days before" as the API wants it: null when empty, else 0 to 60. */
export const parseNotifyDays = (text: string): { value: number | null } | { error: string } => {
  const trimmed = text.trim()
  if (!trimmed) return { value: null }
  if (!/^\d+$/.test(trimmed) || Number(trimmed) > 60) {
    return { error: 'Remind me between 0 and 60 days before.' }
  }
  return { value: Number(trimmed) }
}

export interface DateBody {
  label: string
  kind: PersonDateKind
  day: number
  month: number
  year: number | null
  notify_days_before: number | null
}

/** The body for adding or saving a date, or an error to show. */
export const formToDateBody = (form: DateForm): { body: DateBody } | { error: string } => {
  const label = form.label.trim()
  if (!label) return { error: 'Give the date a name, like Wedding anniversary.' }
  const when = formToBirthday({ day: form.day, month: form.month, year: form.year })
  if ('error' in when) return when
  if (when.value === null) return { error: 'Give the day and the month.' }
  const notify = parseNotifyDays(form.notify)
  if ('error' in notify) return notify
  const parsed = parseBirthDate(when.value)!
  return {
    body: {
      day: parsed.day,
      kind: form.kind,
      label,
      month: parsed.month,
      notify_days_before: notify.value,
      year: parsed.year,
    },
  }
}

export const DATE_KIND_LABELS: Record<PersonDateKind, string> = {
  anniversary: 'Anniversary',
  birthday: 'Birthday',
  other: 'Other',
  remembrance: 'Remembrance',
}

/** One side of a merge: the person's detail and how many notes are about them. */
export interface MergeSide {
  person: Pick<
    PersonDetail,
    | 'id'
    | 'name'
    | 'relationship'
    | 'pronouns'
    | 'birth_date'
    | 'birthday_notify_days_before'
    | 'actor'
    | 'activity_count'
    | 'dates'
    | 'journal_entries'
  >
  notes: number
}

export interface MergeSummary {
  moves: string[]
  filled: string[]
  dropped: string[]
  closing: string
}

const counted = (count: number, one: string, many: string): string | null =>
  count === 0 ? null : `${count} ${count === 1 ? one : many}`

const dateKey = (date: { kind: string; month: number; day: number; label: string }): string =>
  `${date.kind}:${date.month}:${date.day}:${date.label.toLowerCase()}`

const handleOf = (actor: PersonDetail['actor']): string | null => (actor ? (actor.handle ?? actor.uri) : null)

type MergePerson = MergeSide['person']

interface FieldChanges {
  filled: string[]
  dropped: string[]
}

const activitiesMoving = (count: number, keptName: string): string | null => {
  if (count === 0) return null
  return count === 1
    ? `1 activity together (once, if ${keptName} is on it too)`
    : `${count} activities together (once each, where ${keptName} is on them too)`
}

const mergeMoves = (kept: MergeSide, other: MergeSide): string[] => {
  const keptDates = new Set(kept.person.dates.map(dateKey))
  const keptEntries = new Set((kept.person.journal_entries ?? []).map((entry) => entry.id))
  return [
    activitiesMoving(other.person.activity_count, kept.person.name),
    counted(other.person.dates.filter((date) => !keptDates.has(dateKey(date))).length, 'date', 'dates'),
    counted(
      (other.person.journal_entries ?? []).filter((entry) => !keptEntries.has(entry.id)).length,
      'journal entry',
      'journal entries',
    ),
    counted(other.notes, 'note', 'notes'),
  ].filter((line): line is string => line !== null)
}

const textChange = (
  changes: FieldChanges,
  label: string,
  keptName: string,
  mine: string | null,
  theirs: string | null,
) => {
  if (theirs === null) return
  if (mine === null) changes.filled.push(`${label}: ${theirs}`)
  else if (mine !== theirs) changes.dropped.push(`${label} “${theirs}” is dropped: ${keptName} has “${mine}”`)
}

const birthdayChanges = (changes: FieldChanges, k: MergePerson, o: MergePerson) => {
  const kb = k.birth_date ? parseBirthDate(k.birth_date) : null
  const ob = o.birth_date ? parseBirthDate(o.birth_date) : null
  if (!ob) return
  const sameDay = kb !== null && kb.month === ob.month && kb.day === ob.day
  if (!kb) changes.filled.push(`Birthday: ${birthdayLabel(o.birth_date)}`)
  else if (sameDay && kb.year === null && ob.year !== null) changes.filled.push(`Birth year: ${ob.year}`)
  else if (!sameDay || (ob.year !== null && kb.year !== ob.year)) {
    changes.dropped.push(
      `Birthday ${birthdayLabel(o.birth_date)} is dropped: ${k.name} has ${birthdayLabel(k.birth_date)}`,
    )
  }
  if (!kb || sameDay) reminderChange(changes, k, o)
}

const reminderChange = (changes: FieldChanges, k: MergePerson, o: MergePerson) => {
  const theirs = o.birthday_notify_days_before
  const mine = k.birthday_notify_days_before
  if (theirs === null) return
  if (mine === null) changes.filled.push('Birthday reminder')
  else if (mine !== theirs) {
    changes.dropped.push(`The birthday reminder of ${o.name} is dropped: ${k.name} has their own`)
  }
}

/**
 * What merging `other` into `kept` does, by the server's rules: everything of `other` moves except
 * what `kept` already has, and `kept`'s empty fields are filled from `other`; where both have a
 * value, `kept`'s stays.
 */
export const mergeSummary = (kept: MergeSide, other: MergeSide): MergeSummary => {
  const k = kept.person
  const o = other.person
  const changes: FieldChanges = { dropped: [], filled: [] }
  textChange(changes, 'Relationship', k.name, k.relationship, o.relationship)
  textChange(changes, 'Pronouns', k.name, k.pronouns, o.pronouns)
  birthdayChanges(changes, k, o)
  textChange(changes, 'Fediverse account', k.name, handleOf(k.actor), handleOf(o.actor))
  return {
    closing: `${o.name} is then deleted. You can undo the merge, or restore them for 30 days under Recently deleted.`,
    ...changes,
    moves: mergeMoves(kept, other),
  }
}

/** The person a gone person was merged into, whose page theirs now leads to; null when they were not. */
export const mergedIntoId = (
  id: string,
  deleted: readonly Pick<Person, 'id' | 'merged_into'>[] | undefined,
): string | null => deleted?.find((person) => person.id === id)?.merged_into?.id ?? null
