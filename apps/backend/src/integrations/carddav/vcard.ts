import {
  type ContactDate,
  formatBirthDate,
  isValidMonthDay,
  PERSON_DATE_LABEL_MAX,
  PERSON_NAME_MAX,
  searchFold,
} from '@aurboda/api-spec'

export interface VCardProperty {
  /** What ties a property to its label, `ITEM1` in `ITEM1.X-ABDATE`; upper-cased. */
  group: string | null
  name: string
  params: Record<string, string>
  /** As written, with its escapes. */
  value: string
}

export type VCard = VCardProperty[]

export interface Contact {
  uid: string
  name: string
  dates: ContactDate[]
}

export const BIRTHDAY_KEY = 'birthday'

/** The first index of `mark` from `start` on that is not within double quotes; -1 without one. */
const indexUnquoted = (text: string, mark: string, start = 0): number => {
  let quoted = false
  for (let index = start; index < text.length; index++) {
    if (text[index] === '"') quoted = !quoted
    else if (text[index] === mark && !quoted) return index
  }
  return -1
}

const splitUnquoted = (text: string, separator: string): string[] => {
  const parts: string[] = []
  let start = 0
  for (;;) {
    const end = indexUnquoted(text, separator, start)
    if (end === -1) return [...parts, text.slice(start)]
    parts.push(text.slice(start, end))
    start = end + 1
  }
}

const unquoted = (text: string): string => text.replaceAll('"', '')

const paramOf = (text: string): [string, string] => {
  const [name = '', ...value] = text.split('=')
  return [name.trim().toUpperCase(), unquoted(value.join('='))]
}

const propertyOf = (line: string): VCardProperty[] => {
  const colon = indexUnquoted(line, ':')
  if (colon === -1) return []
  const [fullName = '', ...params] = splitUnquoted(line.slice(0, colon), ';')
  const dot = fullName.lastIndexOf('.')
  return [
    {
      group: dot === -1 ? null : fullName.slice(0, dot).trim().toUpperCase(),
      name: fullName
        .slice(dot + 1)
        .trim()
        .toUpperCase(),
      params: Object.fromEntries(params.map(paramOf)),
      value: line.slice(colon + 1),
    },
  ]
}

const isMark = ({ name, value }: VCardProperty, mark: 'BEGIN' | 'END'): boolean =>
  name === mark && value.trim().toUpperCase() === 'VCARD'

/** The cards in a vCard text, each as its properties in order. */
export const parseVCards = (text: string): VCard[] => {
  const cards: VCard[] = []
  let open: VCard | null = null
  const unfolded = text.replaceAll(/\r\n?/g, '\n').replaceAll(/\n[ \t]/g, '')
  for (const property of unfolded.split('\n').flatMap(propertyOf)) {
    if (isMark(property, 'BEGIN')) open = []
    else if (isMark(property, 'END')) {
      if (open) cards.push(open)
      open = null
    } else open?.push(property)
  }
  return cards
}

const unescaped = (value: string): string =>
  value.replaceAll(/\\(.)/gs, (_match, char: string) => (char === 'n' || char === 'N' ? '\n' : char))

/** One line of text, at most `max` characters. */
const cut = (text: string, max: number): string => text.replaceAll(/\s+/g, ' ').trim().slice(0, max).trim()

const DATE_VALUE = /^(?:(\d{4})(\d{2})(\d{2})|(\d{4})-(\d{2})-(\d{2})|--(\d{2})-?(\d{2}))(?:T.*)?$/i

const dateOf = ({ params, value }: VCardProperty): string | null => {
  if (params.VALUE?.toLowerCase() === 'text') return null
  const match = DATE_VALUE.exec(value.trim())
  if (!match) return null
  const [, basicYear, basicMonth, basicDay, isoYear, isoMonth, isoDay, bareMonth, bareDay] = match
  const written = Number(basicYear ?? isoYear ?? 0)
  const year = written < 1 || 'X-APPLE-OMIT-YEAR' in params ? null : written
  const month = Number(basicMonth ?? isoMonth ?? bareMonth)
  const day = Number(basicDay ?? isoDay ?? bareDay)
  return isValidMonthDay(month, day, year) ? formatBirthDate({ day, month, year }) : null
}

/** Apple wraps the labels it has a translation for: `_$!<Anniversary>!$_`. */
const labelText = (value: string): string =>
  cut(unescaped(value).replace(/^\s*_\$!<(.*)>!\$_\s*$/s, '$1'), PERSON_DATE_LABEL_MAX)

const ANNIVERSARY = 'Anniversary'

const labelOf = (card: VCard, { group, name }: VCardProperty): string => {
  if (name !== 'X-ABDATE') return ANNIVERSARY
  const label =
    group === null ? undefined : card.find((other) => other.group === group && other.name === 'X-ABLABEL')
  return (label && labelText(label.value)) || 'Date'
}

const LABELLED_DATES = new Set(['ANNIVERSARY', 'X-ANNIVERSARY', 'X-ABDATE'])

const labelledDates = (card: VCard): ContactDate[] => {
  const byLabel = new Map<string, Map<string, string>>()
  for (const property of card) {
    const date = LABELLED_DATES.has(property.name) ? dateOf(property) : null
    if (!date) continue
    const label = labelOf(card, property)
    const folded = searchFold(label)
    const labels = byLabel.get(folded) ?? new Map<string, string>()
    byLabel.set(folded, labels)
    if (!labels.has(date)) labels.set(date, label)
  }
  return [...byLabel].flatMap(([folded, labels]) =>
    [...labels]
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(
        ([date, label], index): ContactDate => ({
          date,
          key: `date:${folded}${index === 0 ? '' : `#${index + 1}`}`,
          kind: folded === searchFold(ANNIVERSARY) ? 'anniversary' : 'other',
          label,
        }),
      ),
  )
}

const birthdays = (card: VCard): ContactDate[] => {
  const date = card
    .filter(({ name }) => name === 'BDAY')
    .map(dateOf)
    .find((value) => value !== null)
  return date ? [{ date, key: BIRTHDAY_KEY, kind: 'birthday', label: 'Birthday' }] : []
}

/** "Given Family" from an `N` value, `Family;Given;…`. */
const structuredName = (value: string): string => {
  const [family = '', given = ''] = value.split(/(?<!\\);/)
  return unescaped(`${given} ${family}`)
}

/** What Aurboda reads of a card; null for one without a `UID`, which nothing could be linked to. */
export const contactOf = (card: VCard): Contact | null => {
  const valueOf = (name: string): string => card.find((property) => property.name === name)?.value ?? ''
  const uid = unescaped(valueOf('UID')).trim()
  if (!uid) return null
  const name =
    [unescaped(valueOf('FN')), structuredName(valueOf('N')), uid]
      .map((candidate) => cut(candidate, PERSON_NAME_MAX))
      .find(Boolean) ?? uid
  // A label that itself ends in `#2` can take the key of another label's second date.
  const byKey = new Map([...birthdays(card), ...labelledDates(card)].map((date) => [date.key, date]))
  return { dates: [...byKey.values()], name, uid }
}
