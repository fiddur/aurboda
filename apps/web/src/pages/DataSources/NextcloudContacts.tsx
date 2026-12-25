import type {
  FailedNextcloudContact,
  LinkedNextcloudContact,
  NextcloudAddressbook,
  NextcloudContact,
} from '@aurboda/api-spec'

import { PERSON_NOTIFY_DAYS_MAX } from '@aurboda/api-spec'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'preact/hooks'

import {
  apiErrorMessage,
  fetchNextcloudContacts,
  fetchPeople,
  linkNextcloudContacts,
  PEOPLE_KEY,
} from '../../state/api'
import { parseNotifyDays } from '../People/people-view'
import {
  contactDatesText,
  contactKey,
  contactTarget,
  type ContactTargets,
  failureText,
  linkBodies,
  linkedText,
  shownContacts,
  withToggled,
} from './nextcloud'
import './nextcloudContacts.scss'

export const NEXTCLOUD_CONTACTS_KEY = ['nextcloudContacts']

const SECTION_ID = 'contacts'

const errorText = (error: unknown, fallback: string): string =>
  apiErrorMessage(error, error instanceof Error ? error.message : fallback)

function PersonSelect({
  contact,
  linkedPeople,
  onChange,
  target,
}: {
  contact: NextcloudContact
  linkedPeople: ReadonlySet<string>
  onChange: (personId: string | null) => void
  target: string | null
}) {
  const { data, error } = useQuery({
    queryFn: () => fetchPeople(),
    queryKey: [...PEOPLE_KEY, { archived: false }],
  })
  if (error) return <span class="field-description warning">Couldn’t load the people.</span>
  if (!data) return <span class="field-description">Loading…</span>
  const people = (data.people ?? []).filter(({ id }) => !linkedPeople.has(id))
  return (
    <select
      aria-label={`Link ${contact.name} to`}
      value={target ?? ''}
      onChange={(e) => onChange(e.currentTarget.value || null)}
    >
      <option value="">New person</option>
      {people.map(({ id, name }) => (
        <option key={id} value={id}>
          Link to {name}
        </option>
      ))}
    </select>
  )
}

function ContactRow({
  checked,
  contact,
  disabled,
  linkedPeople,
  onTarget,
  onToggle,
  target,
}: {
  checked: boolean
  contact: NextcloudContact
  disabled: boolean
  linkedPeople: ReadonlySet<string>
  onTarget: (personId: string | null) => void
  onToggle: () => void
  target: string | null
}) {
  const [choosing, setChoosing] = useState(false)
  const { addressbook_name, name, person, suggested_person } = contact
  const details = [addressbook_name, contactDatesText(contact) || 'no dates'].join(' · ')
  return (
    <li class="calendar-item">
      <div class="calendar-info">
        {person ? (
          <span class="nextcloud-contact-name">{name}</span>
        ) : (
          <label class="checkbox-field">
            <input type="checkbox" checked={checked} disabled={disabled} onChange={onToggle} />
            {name}
          </label>
        )}
        <span class="field-description">{details}</span>
      </div>
      {person ? (
        <span>
          Linked to <a href={`/people/${encodeURIComponent(person.id)}`}>{person.name}</a>
        </span>
      ) : choosing ? (
        <PersonSelect contact={contact} linkedPeople={linkedPeople} target={target} onChange={onTarget} />
      ) : (
        <span class="nextcloud-contact-target">
          {suggested_person ? `Link to ${suggested_person.name}` : 'New person'}
          <button
            type="button"
            class="nextcloud-contact-change"
            aria-label={`Change whom ${name} is linked to`}
            disabled={disabled}
            onClick={() => setChoosing(true)}
          >
            Change
          </button>
        </span>
      )}
    </li>
  )
}

interface Outcome {
  linked: LinkedNextcloudContact[]
  failures: string[]
}

function OutcomeMessage({ outcome }: { outcome: Outcome }) {
  return (
    <div role="status">
      <p class="field-description">{linkedText(outcome.linked)}</p>
      {outcome.failures.length > 0 && (
        <ul class="field-description warning">
          {outcome.failures.map((failure, index) => (
            <li key={index}>{failure}</li>
          ))}
        </ul>
      )}
    </div>
  )
}

function UnreadAddressbooks({ addressbooks }: { addressbooks: NextcloudAddressbook[] }) {
  return (
    <>
      {addressbooks.flatMap(({ display_name, error, href }) =>
        error
          ? [
              <p key={href} class="field-description warning">
                {display_name}: {error}
              </p>,
            ]
          : [],
      )}
    </>
  )
}

function ContactPicker({
  addressbooks,
  contacts,
}: {
  addressbooks: NextcloudAddressbook[]
  contacts: NextcloudContact[]
}) {
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [onlyWithDates, setOnlyWithDates] = useState(true)
  const [ticked, setTicked] = useState<string[]>([])
  const [targets, setTargets] = useState<ContactTargets>({})
  const [notify, setNotify] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  const linkedPeople = useMemo(
    () => new Set(contacts.flatMap(({ person }) => (person ? [person.id] : []))),
    [contacts],
  )
  const shown = shownContacts(contacts, { onlyWithDates, query })
  const count = linkBodies(contacts, ticked, targets, null).reduce(
    (sum, body) => sum + body.contacts.length,
    0,
  )

  const submit = async (e: Event) => {
    e.preventDefault()
    const reminder = parseNotifyDays(notify)
    if ('error' in reminder) return setError(reminder.error)
    setError(null)
    setOutcome(null)
    setSaving(true)
    const linked: LinkedNextcloudContact[] = []
    const failed: FailedNextcloudContact[] = []
    try {
      for (const body of linkBodies(contacts, ticked, targets, reminder.value)) {
        const answer = await linkNextcloudContacts(body)
        linked.push(...answer.data)
        failed.push(...answer.failed)
      }
      setTicked([])
    } catch (err) {
      setError(errorText(err, 'Could not link the contacts'))
    } finally {
      if (linked.length + failed.length > 0) {
        setOutcome({ failures: failed.map((failure) => failureText(failure, contacts)), linked })
      }
      await Promise.all(
        [NEXTCLOUD_CONTACTS_KEY, PEOPLE_KEY].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      )
      setSaving(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <UnreadAddressbooks addressbooks={addressbooks} />
      <div class="nextcloud-contacts-filter">
        <input
          type="search"
          placeholder="Search by name"
          aria-label="Search contacts by name"
          value={query}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
        <label class="checkbox-field">
          <input
            type="checkbox"
            role="switch"
            checked={onlyWithDates}
            onChange={(e) => setOnlyWithDates(e.currentTarget.checked)}
          />
          Only contacts with dates
        </label>
      </div>
      {shown.length === 0 ? (
        <p class="field-description">
          {contacts.length === 0 ? 'No contacts to show.' : 'No contact matches.'}
        </p>
      ) : (
        <ul class="calendars-list nextcloud-contacts">
          {shown.map((contact) => {
            const key = contactKey(contact)
            return (
              <ContactRow
                key={key}
                contact={contact}
                checked={ticked.includes(key)}
                disabled={saving}
                linkedPeople={linkedPeople}
                target={contactTarget(contact, targets)}
                onTarget={(personId) => setTargets((current) => ({ ...current, [key]: personId }))}
                onToggle={() => setTicked(withToggled(ticked, key))}
              />
            )
          })}
        </ul>
      )}
      <label class="nextcloud-contacts-reminder">
        Remind me{' '}
        <input
          type="number"
          inputMode="numeric"
          min={0}
          max={PERSON_NOTIFY_DAYS_MAX}
          aria-label="Days before"
          placeholder="–"
          value={notify}
          onInput={(e) => setNotify(e.currentTarget.value)}
        />{' '}
        days before each date <small>(empty for no reminder, 0 on the day)</small>
      </label>
      <button type="submit" class="connect-button" disabled={saving || count === 0}>
        {saving ? 'Adding…' : `Add ${count} ${count === 1 ? 'contact' : 'contacts'} to People`}
      </button>
      {outcome && <OutcomeMessage outcome={outcome} />}
      {error && (
        <p class="garmin-sync-message error" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}

export function NextcloudContactsSection() {
  const [open, setOpen] = useState(false)
  const { data, error, isFetching } = useQuery({
    enabled: open,
    queryFn: fetchNextcloudContacts,
    queryKey: NEXTCLOUD_CONTACTS_KEY,
    refetchOnWindowFocus: false,
    retry: false,
  })

  useEffect(() => {
    if (window.location.hash !== `#${SECTION_ID}`) return
    document.getElementById(SECTION_ID)?.scrollIntoView({ block: 'start' })
  }, [])

  return (
    <section class="settings-section" id={SECTION_ID}>
      <h2>Contacts</h2>
      <p class="section-description">
        Birthdays and anniversaries from the contacts you pick go into <a href="/people">People</a>. Aurboda
        never changes your contacts.
      </p>
      {!open && (
        <button type="button" class="connect-button" onClick={() => setOpen(true)}>
          Choose contacts
        </button>
      )}
      {open && !data && isFetching && <div class="loading">Loading...</div>}
      {open && error && (
        <p class="garmin-sync-message error" role="alert">
          {errorText(error, 'Failed to list the contacts')}
        </p>
      )}
      {open && data && <ContactPicker addressbooks={data.addressbooks} contacts={data.data} />}
    </section>
  )
}
